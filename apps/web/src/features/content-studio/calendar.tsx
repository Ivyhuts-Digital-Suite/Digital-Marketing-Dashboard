'use client';

import Link from 'next/link';
import { useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight, Plus, Trash2 } from 'lucide-react';
import { addDays, CONTENT_FORMAT_LABELS, CONTENT_PLATFORM_LABELS, CONTENT_PLATFORMS, PLATFORM_RULES, type ContentFormat, type ContentPlatform } from '@mp/shared';
import type { CalendarEntryDto, ContentListItemDto } from '@mp/types';
import { apiFormErrors } from '@/lib/forms';
import { useWorkspace } from '@/lib/session';
import { cn } from '@/lib/cn';
import { PageContainer, PageHeader } from '@/components/layout/page';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Select } from '@/components/ui/form';
import { Alert, Card } from '@/components/ui/primitives';
import { ErrorState, LoadingState } from '@/components/ui/states';
import { errorMessage } from '@/features/crm/presentation';
import { useCs, useCsMutation } from './api';
import { ItemRows } from './overview';
import { ContentNoAccess, ContentStatusBadge, ContentTabs, dateShort, Section } from './shared';

const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** Month grid starting on Monday, as YYYY-MM-DD strings. */
function monthGrid(year: number, month: number) {
  const first = new Date(year, month, 1);
  const start = iso(new Date(year, month, 1 - ((first.getDay() + 6) % 7)));
  return Array.from({ length: 42 }, (_, i) => addDays(start, i));
}

export function CalendarPage() {
  const { can } = useWorkspace();
  const now = new Date();
  const [cursor, setCursor] = useState({ year: now.getFullYear(), month: now.getMonth() });
  const [view, setView] = useState<'month' | 'list'>('month');
  const [platform, setPlatform] = useState('');
  const [plan, setPlan] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const days = useMemo(() => monthGrid(cursor.year, cursor.month), [cursor]);
  const from = days[0]!;
  const to = days[41]!;
  const cal = useCs<{ entries: CalendarEntryDto[]; unscheduled: ContentListItemDto[] }>(`/calendar?from=${from}&to=${to}${platform ? `&platform=${platform}` : ''}`, { keepPrevious: true });
  const remove = useCsMutation((id: string) => ({ path: `/calendar/entries/${id}`, method: 'DELETE' }));
  const today = iso(now);
  const monthLabel = new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric' }).format(new Date(cursor.year, cursor.month, 1));
  const shift = (d: number) => setCursor(({ year, month }) => ({ year: month + d < 0 ? year - 1 : month + d > 11 ? year + 1 : year, month: (month + d + 12) % 12 }));
  if (!can('content:read'))
    return (
      <PageContainer>
        <ContentNoAccess />
      </PageContainer>
    );
  const entries = cal.data?.entries ?? [];
  const byDay = (d: string) => entries.filter((e) => e.date === d);
  const monthEntries = entries.filter((e) => e.date.slice(5, 7) === String(cursor.month + 1).padStart(2, '0'));
  return (
    <PageContainer>
      <PageHeader title="Content calendar" description="Internal planning calendar. Scheduling here never posts to a platform; record the publication after posting." />
      <ContentTabs />
      {error && <Alert tone="danger" className="mb-4">{error}</Alert>}
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_320px]">
        <Card>
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border p-3">
            <div className="flex items-center gap-1">
              <Button variant="ghost" size="icon" aria-label="Previous month" onClick={() => shift(-1)}><ChevronLeft className="size-4" aria-hidden /></Button>
              <h2 className="min-w-36 text-center text-sm font-semibold" aria-live="polite">{monthLabel}</h2>
              <Button variant="ghost" size="icon" aria-label="Next month" onClick={() => shift(1)}><ChevronRight className="size-4" aria-hidden /></Button>
              <Button variant="ghost" size="sm" onClick={() => setCursor({ year: now.getFullYear(), month: now.getMonth() })}>Today</Button>
            </div>
            <div className="flex items-center gap-2">
              <Select aria-label="Platform" className="w-auto" value={platform} onChange={(e) => setPlatform(e.target.value)}>
                <option value="">All platforms</option>
                {CONTENT_PLATFORMS.map((p) => <option key={p} value={p}>{CONTENT_PLATFORM_LABELS[p]}</option>)}
              </Select>
              <Select aria-label="View" className="w-auto" value={view} onChange={(e) => setView(e.target.value as 'month' | 'list')}>
                <option value="month">Month</option>
                <option value="list">List</option>
              </Select>
            </div>
          </div>
          {cal.isError ? (
            <ErrorState error={cal.error} onRetry={() => void cal.refetch()} />
          ) : !cal.data ? (
            <LoadingState />
          ) : view === 'list' ? (
            monthEntries.length ? (
              <ul className="divide-y divide-border">
                {monthEntries.map((e) => <EntryRow key={e.id} e={e} onDelete={can('content:schedule') && e.kind === 'PLAN' ? () => void remove.mutateAsync(e.id).catch((err) => setError(errorMessage(err))) : undefined} />)}
              </ul>
            ) : (
              <p className="p-6 text-center text-sm text-muted">Nothing planned or scheduled this month.</p>
            )
          ) : (
            <div className="overflow-x-auto">
              <div className="grid min-w-[42rem] grid-cols-7 text-xs">
                {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => <div key={d} className="border-b border-border px-2 py-1.5 font-medium text-muted">{d}</div>)}
                {days.map((d) => {
                  const inMonth = Number(d.slice(5, 7)) === cursor.month + 1;
                  return (
                    <div key={d} className={cn('group min-h-24 border-b border-r border-border p-1.5', !inMonth && 'bg-surface-muted/50')}>
                      <div className="mb-1 flex items-center justify-between">
                        <span className={cn('inline-flex size-6 items-center justify-center rounded-full', d === today ? 'bg-primary font-semibold text-primary-foreground' : inMonth ? 'text-foreground' : 'text-subtle')}>{Number(d.slice(8))}</span>
                        {can('content:schedule') && (
                          <button type="button" aria-label={`Plan content on ${dateShort(d)}`} onClick={() => setPlan(d)} className="rounded p-0.5 text-subtle opacity-0 hover:bg-surface-hover hover:text-foreground focus:opacity-100 group-hover:opacity-100">
                            <Plus className="size-3.5" aria-hidden />
                          </button>
                        )}
                      </div>
                      <ul className="space-y-1">
                        {byDay(d).map((e) => (
                          <li key={e.id}>
                            {e.content ? (
                              <Link href={`/content-studio/${e.content.id}`} className="block truncate rounded bg-primary-soft px-1.5 py-0.5 text-primary hover:underline" title={`${e.title} · ${CONTENT_PLATFORM_LABELS[e.platform]}`}>
                                {e.time ? `${e.time} ` : ''}{e.title}
                              </Link>
                            ) : (
                              <span className="block truncate rounded border border-dashed border-border px-1.5 py-0.5 text-muted" title={`Planned: ${e.title}`}>{e.title}</span>
                            )}
                          </li>
                        ))}
                      </ul>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </Card>
        <aside className="space-y-4">
          <Section title="Ready to schedule" description="Drafts and approved content without a date. Approved content can be scheduled from its page.">
            <ItemRows items={cal.data?.unscheduled ?? []} empty="Nothing waiting." />
          </Section>
          <Section title="How the calendar works">
            <ul className="list-disc space-y-1 pl-4 text-sm text-muted">
              <li>Approved content can be scheduled (date and optional time) by members with scheduling permission.</li>
              <li>Planned slots reserve a day for content that does not exist yet.</li>
              <li>After posting on the platform, open the content and record the publication.</li>
            </ul>
          </Section>
        </aside>
      </div>
      <PlanDialog date={plan} onClose={() => setPlan(null)} />
    </PageContainer>
  );
}

function EntryRow({ e, onDelete }: { e: CalendarEntryDto; onDelete?: (() => void) | undefined }) {
  return (
    <li className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-sm">
      <span className="min-w-0">
        <span className="block truncate font-medium">{e.content ? <Link href={`/content-studio/${e.content.id}`} className="hover:text-primary hover:underline">{e.title}</Link> : e.title}</span>
        <span className="text-xs text-muted">{dateShort(e.date)}{e.time ? ` ${e.time}` : ''} · {CONTENT_PLATFORM_LABELS[e.platform]} · {e.kind === 'PLAN' ? 'planned slot' : CONTENT_FORMAT_LABELS[e.format]}{e.notes ? ` · ${e.notes}` : ''}</span>
      </span>
      <span className="flex items-center gap-2">
        {e.content && <ContentStatusBadge status={e.content.status} />}
        {onDelete && <Button variant="ghost" size="icon" aria-label={`Remove planned slot ${e.title}`} onClick={onDelete}><Trash2 className="size-4" aria-hidden /></Button>}
      </span>
    </li>
  );
}

function PlanDialog({ date, onClose }: { date: string | null; onClose: () => void }) {
  const [f, setF] = useState({ title: '', platform: 'INSTAGRAM' as ContentPlatform, format: 'FEED_POST' as ContentFormat, time: '', notes: '' });
  const [errors, setErrors] = useState<{ fields: Record<string, string>; message: string } | null>(null);
  const create = useCsMutation((body: unknown) => ({ path: '/calendar/entries', method: 'POST', body }));
  return (
    <Dialog open={Boolean(date)} onClose={onClose} title={`Plan content${date ? ` on ${dateShort(date)}` : ''}`} description="Reserves a slot in the internal calendar.">
      <form
        className="space-y-3"
        onSubmit={async (e) => {
          e.preventDefault();
          setErrors(null);
          try {
            await create.mutateAsync({ title: f.title, platform: f.platform, format: f.format, date, ...(f.time && { time: f.time }), ...(f.notes && { notes: f.notes }) });
            setF({ ...f, title: '', notes: '' });
            onClose();
          } catch (err) {
            setErrors(apiFormErrors(err));
          }
        }}
      >
        <Field label="Title" error={errors?.fields.title}>{(p) => <Input {...p} required maxLength={200} value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} />}</Field>
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Platform">
            {(p) => (
              <Select {...p} value={f.platform} onChange={(e) => { const v = e.target.value as ContentPlatform; setF({ ...f, platform: v, format: PLATFORM_RULES[v].formats[0]! }); }}>
                {CONTENT_PLATFORMS.map((x) => <option key={x} value={x}>{CONTENT_PLATFORM_LABELS[x]}</option>)}
              </Select>
            )}
          </Field>
          <Field label="Format">
            {(p) => (
              <Select {...p} value={f.format} onChange={(e) => setF({ ...f, format: e.target.value as ContentFormat })}>
                {PLATFORM_RULES[f.platform].formats.map((x) => <option key={x} value={x}>{CONTENT_FORMAT_LABELS[x]}</option>)}
              </Select>
            )}
          </Field>
          <Field label="Time (optional)">{(p) => <Input {...p} type="time" value={f.time} onChange={(e) => setF({ ...f, time: e.target.value })} />}</Field>
        </div>
        <Field label="Notes (optional)">{(p) => <Input {...p} maxLength={1000} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} />}</Field>
        {errors?.message && <Alert tone="danger">{errors.message}</Alert>}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="submit" loading={create.isPending}>Add to calendar</Button>
        </div>
      </form>
    </Dialog>
  );
}
