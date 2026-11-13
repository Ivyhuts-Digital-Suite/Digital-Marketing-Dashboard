'use client';

import { useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { TrendingUp } from 'lucide-react';
import type { MarketTrendDto, TrendScanDto } from '@mp/types';
import { apiFormErrors } from '@/lib/forms';
import { useWorkspace } from '@/lib/session';
import { PageContainer, PageHeader } from '@/components/layout/page';
import { Button, ButtonLink } from '@/components/ui/button';
import { Field, Input, Select } from '@/components/ui/form';
import { Alert, Badge, Card } from '@/components/ui/primitives';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/states';
import { TaskProgress } from '@/features/ai/shared';
import { useApi, useApiMutation } from './api';
import { NoIntelAccess } from './competitors';
import { WhyButton } from './why';

const day = (iso: string) => new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(new Date(iso));

export function TrendsPage() {
  const { can } = useWorkspace();
  const params = useSearchParams();
  const [filters, setFilters] = useState({ status: '', market: '' });
  const qs = new URLSearchParams(Object.entries(filters).filter(([, v]) => v) as Array<[string, string]>).toString();
  const data = useApi<{ items: MarketTrendDto[]; scans: TrendScanDto[] }>(`/intelligence/trends${qs ? `?${qs}` : ''}`, { keepPrevious: true });
  const status = useApi<{ scans: { available: boolean; reason: string | null } }>('/intelligence/status');
  const [form, setForm] = useState({ topic: params.get('topic') ?? '', industry: '', markets: '', windowDays: '90' });
  const [taskId, setTaskId] = useState<string | null>(null);
  const [errors, setErrors] = useState<{ fields: Record<string, string>; message: string } | null>(null);
  const scan = useApiMutation((body: unknown) => ({ path: '/intelligence/trends/scan', method: 'POST', body }));
  const dismiss = useApiMutation((t: MarketTrendDto) => ({ path: `/intelligence/trends/${t.id}`, method: 'PATCH', body: { status: 'DISMISSED', version: t.version } }));
  if (!can('intelligence:read'))
    return (
      <PageContainer>
        <NoIntelAccess />
      </PageContainer>
    );
  const scanAvailable = status.data?.scans.available ?? false;
  return (
    <PageContainer>
      <PageHeader title="Market trends" description="Trends are kept only when at least two dated sources from different sites show them inside the scan window, and they are tracked over time." />
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_340px]">
        <div className="space-y-4">
          <div className="flex flex-wrap gap-2">
            <Select aria-label="Status" className="w-auto" value={filters.status} onChange={(e) => setFilters({ ...filters, status: e.target.value })}>
              <option value="">Active and watched</option>
              <option value="ACTIVE">Active</option>
              <option value="WATCH">Watching</option>
              <option value="STALE">Stale</option>
              <option value="DISMISSED">Dismissed</option>
            </Select>
            <Input aria-label="Market" placeholder="Market" className="w-40" value={filters.market} onChange={(e) => setFilters({ ...filters, market: e.target.value })} />
          </div>
          {data.isError ? (
            <ErrorState error={data.error} onRetry={() => void data.refetch()} />
          ) : !data.data ? (
            <LoadingState />
          ) : !data.data.items.length ? (
            <Card><EmptyState icon={TrendingUp} title="No trends yet" description="Run a scan to look for trends with dated evidence." /></Card>
          ) : (
            data.data.items.map((t) => (
              <Card key={t.id} className="p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-base font-semibold">{t.title}</h2>
                  <span className="flex gap-1.5">
                    <Badge tone={t.direction === 'DECLINING' ? 'warning' : 'primary'}>{t.direction.toLowerCase()}</Badge>
                    {t.status !== 'ACTIVE' && <Badge>{t.status.toLowerCase()}</Badge>}
                  </span>
                </div>
                <p className="mt-1 text-sm">{t.description}</p>
                <dl className="mt-3 grid gap-2 text-sm sm:grid-cols-2">
                  <div><dt className="text-xs font-semibold uppercase text-muted">Who is affected</dt><dd>{t.audience ?? '—'}</dd></div>
                  <div><dt className="text-xs font-semibold uppercase text-muted">Why it matters to you</dt><dd>{t.explanation.whyItMatters}</dd></div>
                  <div><dt className="text-xs font-semibold uppercase text-muted">Relevance to your products</dt><dd>{t.explanation.relevance}</dd></div>
                  <div><dt className="text-xs font-semibold uppercase text-muted">Opportunity</dt><dd>{t.explanation.opportunity}</dd></div>
                </dl>
                {t.explanation.contentIdeas.length > 0 && <p className="mt-2 text-sm text-muted">Content ideas: {t.explanation.contentIdeas.join(' · ')}</p>}
                <p className="mt-2 text-xs text-subtle">First seen {day(t.firstSeenAt)} · last seen {day(t.lastSeenAt)} · {t.evidence.length} dated source(s) · {t.observations.length} scan(s)</p>
                <div className="mt-2 flex flex-wrap items-center gap-3">
                  <WhyButton title={t.title} explanation={t.explanation} />
                  {can('content:create') && <ButtonLink href={`/content-studio/briefs/new?topic=${encodeURIComponent(t.title)}`} variant="secondary" size="sm">Create a brief</ButtonLink>}
                  {can('intelligence:manage') && t.status !== 'DISMISSED' && <Button variant="ghost" size="sm" onClick={() => void dismiss.mutateAsync(t)}>Dismiss</Button>}
                </div>
              </Card>
            ))
          )}
        </div>
        <aside className="space-y-4">
          {can('intelligence:manage') && (
            <Card className="p-4">
              <h2 className="mb-2 text-sm font-semibold">Scan for trends</h2>
              {!scanAvailable && status.data && <Alert tone="info" className="mb-3">{status.data.scans.reason}</Alert>}
              {taskId ? (
                <TaskProgress taskId={taskId} label="Trend scan" onDone={(t) => <div className="space-y-2"><Alert tone={t.status === 'SUCCEEDED' ? 'success' : 'warning'}>{t.status === 'SUCCEEDED' ? 'Scan finished.' : (t.error?.message ?? 'The scan did not find enough evidence.')}</Alert><Button size="sm" variant="secondary" onClick={() => setTaskId(null)}>New scan</Button></div>} />
              ) : (
                <form
                  className="space-y-3"
                  onSubmit={async (e) => {
                    e.preventDefault();
                    setErrors(null);
                    try {
                      const r = (await scan.mutateAsync({ topic: form.topic, industry: form.industry || undefined, markets: form.markets.split(',').map((m) => m.trim()).filter(Boolean), windowDays: Number(form.windowDays) })) as { taskId: string };
                      setTaskId(r.taskId);
                    } catch (err) {
                      setErrors(apiFormErrors(err));
                    }
                  }}
                >
                  <fieldset disabled={!scanAvailable} className="space-y-3">
                    <Field label="Topic or industry" error={errors?.fields.topic}>{(p) => <Input {...p} required minLength={3} value={form.topic} onChange={(e) => setForm({ ...form, topic: e.target.value })} />}</Field>
                    <Field label="Industry (optional)">{(p) => <Input {...p} value={form.industry} onChange={(e) => setForm({ ...form, industry: e.target.value })} />}</Field>
                    <Field label="Markets (comma separated)">{(p) => <Input {...p} value={form.markets} onChange={(e) => setForm({ ...form, markets: e.target.value })} />}</Field>
                    <Field label="Look back">
                      {(p) => (
                        <Select {...p} value={form.windowDays} onChange={(e) => setForm({ ...form, windowDays: e.target.value })}>
                          <option value="30">30 days</option>
                          <option value="90">90 days</option>
                          <option value="180">180 days</option>
                          <option value="365">1 year</option>
                        </Select>
                      )}
                    </Field>
                  </fieldset>
                  {errors?.message && <Alert tone="danger">{errors.message}</Alert>}
                  <Button type="submit" disabled={!scanAvailable} loading={scan.isPending} className="w-full">Run scan</Button>
                </form>
              )}
            </Card>
          )}
          {data.data && data.data.scans.length > 0 && (
            <Card className="p-4">
              <h2 className="mb-2 text-sm font-semibold">Recent scans</h2>
              <ul className="space-y-2 text-sm">
                {data.data.scans.map((s) => (
                  <li key={s.id}>
                    <span className="font-medium">{s.topic}</span> <span className="text-xs text-muted">· {day(s.createdAt)} · {s.status.toLowerCase()}</span>
                    <span className="block text-xs text-muted">{s.status === 'FAILED' ? s.error : `${s.sources} source(s), ${s.kept} trend(s) kept, ${s.rejected.length} rejected`}</span>
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </aside>
      </div>
    </PageContainer>
  );
}
