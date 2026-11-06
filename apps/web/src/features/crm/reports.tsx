'use client';

import Link from 'next/link';
import type { ReactNode } from 'react';
import { LEAD_SOURCE_TYPE_LABELS, type LeadSourceType } from '@mp/shared';
import type { AttributionRevenueDto, ForecastDto, PerformanceDto, PipelineReportDto } from '@mp/types';
import { cn } from '@/lib/cn';
import { useWorkspace } from '@/lib/session';
import { PageContainer, PageHeader } from '@/components/layout/page';
import { Input, Select } from '@/components/ui/form';
import { Alert, Badge, Card, CardHeader } from '@/components/ui/primitives';
import { EmptyState, ErrorState, TableSkeleton } from '@/components/ui/states';
import { useCrm, usePipelines, useUrlFilters } from './api';
import { CrmTabs, dealSourceLabel, MemberSelect, Money, NoAccess, RecordLink, shortDate, todayIso } from './presentation';

const KEYS = ['view', 'from', 'to', 'granularity', 'pipelineId', 'ownerId', 'currency'] as const;
const EVIDENCE_LABELS: Record<string, { label: string; help: string }> = {
  VERIFIED: { label: 'Verified', help: 'Click ID matched to a synced campaign' },
  INFERRED: { label: 'Inferred', help: 'UTM parameters or form matched to a campaign' },
  MANUAL: { label: 'Manual', help: 'Campaign assigned by a team member' },
  PARTIAL: { label: 'Partial', help: 'Platform known, campaign not identified' },
  UNKNOWN: { label: 'Unknown', help: 'No origin lead or no campaign evidence' },
};

function Table({ caption, head, children }: { caption: string; head: ReactNode; children: ReactNode }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <caption className="sr-only">{caption}</caption>
        <thead className="border-b border-border text-left text-xs text-muted">{head}</thead>
        <tbody className="divide-y divide-border">{children}</tbody>
      </table>
    </div>
  );
}
const th = (label: string, right = false) => (
  <th scope="col" className={cn('px-4 py-2 font-medium', right && 'text-right')}>
    {label}
  </th>
);

function firstOfMonth(offsetMonths: number) {
  const d = new Date();
  d.setDate(1);
  d.setMonth(d.getMonth() + offsetMonths);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`;
}
function endOfMonth(offsetMonths: number) {
  const d = new Date();
  d.setDate(1);
  d.setMonth(d.getMonth() + offsetMonths + 1);
  d.setDate(0);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function SalesReportsPage() {
  const { can } = useWorkspace();
  const { params, set } = useUrlFilters(KEYS);
  const pipelines = usePipelines();
  const view = (params.get('view') ?? 'pipeline') as 'pipeline' | 'forecast' | 'performance' | 'attribution';
  const defaults = view === 'forecast' ? { from: firstOfMonth(0), to: endOfMonth(5) } : { from: firstOfMonth(-2), to: todayIso() };
  const from = params.get('from') ?? defaults.from;
  const to = params.get('to') ?? defaults.to;
  const common = new URLSearchParams();
  for (const k of ['pipelineId', 'ownerId', 'currency'] as const) if (params.get(k)) common.set(k, params.get(k)!);
  const ranged = new URLSearchParams(common);
  ranged.set('from', from);
  ranged.set('to', to);
  const attrQ = new URLSearchParams({ from, to, ...(params.get('pipelineId') && { pipelineId: params.get('pipelineId')! }), ...(params.get('currency') && { currency: params.get('currency')! }) });
  const pipeline = useCrm<PipelineReportDto>(view === 'pipeline' ? `/crm/reports/pipeline?${common}` : null, 'crm_reports:read');
  const forecast = useCrm<ForecastDto>(view === 'forecast' ? `/crm/reports/forecast?${ranged}&granularity=${params.get('granularity') ?? 'month'}` : null, 'crm_reports:read');
  const performance = useCrm<PerformanceDto>(view === 'performance' ? `/crm/reports/performance?${ranged}` : null, 'crm_reports:read');
  const attribution = useCrm<AttributionRevenueDto>(view === 'attribution' ? `/crm/reports/attribution?${attrQ}` : null, 'crm_reports:read');
  if (!can('crm_reports:read')) return <NoAccess title="Sales reports" what="sales reports" />;

  const tab = (key: typeof view, label: string) => (
    <button type="button" role="tab" aria-selected={view === key} onClick={() => set({ view: key === 'pipeline' ? undefined : key, from: undefined, to: undefined })} className={cn('rounded-md px-3 py-1.5 text-sm font-medium', view === key ? 'bg-surface text-foreground shadow-xs' : 'text-muted hover:text-foreground')}>
      {label}
    </button>
  );
  const active = { pipeline, forecast, performance, attribution }[view];

  return (
    <PageContainer className="max-w-350">
      <PageHeader title="Sales reports" description={`Calculated from CRM deals only — not from ad platform conversions. ${can('crm:access_all') ? 'Covers all deals.' : 'Covers deals you own or that are shared with you.'}`} />
      <CrmTabs />
      <div role="tablist" aria-label="Report" className="mb-4 inline-flex flex-wrap gap-1 rounded-lg bg-surface-muted p-1">
        {tab('pipeline', 'Pipeline')}
        {tab('forecast', 'Forecast')}
        {tab('performance', 'Performance')}
        {tab('attribution', 'Revenue attribution')}
      </div>
      <Card className="mb-4">
        <div className="flex flex-wrap items-end gap-3 px-4 py-3">
          {view !== 'pipeline' && (
            <>
              <label className="flex flex-col gap-1">
                <span className="text-xs font-medium text-muted">{view === 'forecast' ? 'Close from' : 'From'}</span>
                <Input type="date" className="w-40" value={from} onChange={(e) => set({ from: e.target.value || undefined })} />
              </label>
              <label className="flex flex-col gap-1">
                <span className="text-xs font-medium text-muted">To</span>
                <Input type="date" className="w-40" value={to} onChange={(e) => set({ to: e.target.value || undefined })} />
              </label>
            </>
          )}
          {view === 'forecast' && (
            <label className="flex flex-col gap-1">
              <span className="text-xs font-medium text-muted">Group by</span>
              <Select aria-label="Group by" className="w-32" value={params.get('granularity') ?? 'month'} onChange={(e) => set({ granularity: e.target.value === 'month' ? undefined : e.target.value })}>
                <option value="month">Month</option>
                <option value="quarter">Quarter</option>
              </Select>
            </label>
          )}
          <label className="flex flex-col gap-1">
            <span className="text-xs font-medium text-muted">Pipeline</span>
            <Select aria-label="Pipeline" className="w-40" value={params.get('pipelineId') ?? ''} onChange={(e) => set({ pipelineId: e.target.value || undefined })}>
              <option value="">All</option>
              {pipelines.data?.pipelines.map((p) => (
                <option key={p.id} value={p.id}>{p.name}</option>
              ))}
            </Select>
          </label>
          {view !== 'attribution' && can('crm:access_all') && (
            <label className="flex flex-col gap-1">
              <span className="text-xs font-medium text-muted">Owner</span>
              <MemberSelect label="Owner" includeAll value={params.get('ownerId') ?? ''} onChange={(v) => set({ ownerId: v || undefined })} />
            </label>
          )}
        </div>
      </Card>

      {active.isPending ? (
        <Card><TableSkeleton rows={5} /></Card>
      ) : active.isError ? (
        <Card><ErrorState error={active.error} onRetry={() => active.refetch()} /></Card>
      ) : view === 'pipeline' && pipeline.data ? (
        <PipelineReport data={pipeline.data} />
      ) : view === 'forecast' && forecast.data ? (
        <ForecastReport data={forecast.data} />
      ) : view === 'performance' && performance.data ? (
        <PerformanceReport data={performance.data} />
      ) : attribution.data ? (
        <AttributionReport data={attribution.data} />
      ) : null}
    </PageContainer>
  );
}

function PipelineReport({ data }: { data: PipelineReportDto }) {
  if (!data.currencies.length) return <Card><EmptyState title="No open deals with an amount" description={data.unvaluedOpenDeals ? `${data.unvaluedOpenDeals} open deal(s) have no amount yet.` : 'Create deals to see your pipeline.'} /></Card>;
  return (
    <div className="space-y-5">
      {data.unvaluedOpenDeals > 0 && <Alert tone="info">{data.unvaluedOpenDeals} open deal(s) have no amount and are counted nowhere below.</Alert>}
      {data.currencies.map((c) => (
        <Card key={c.currency}>
          <CardHeader title={`${c.currency} pipeline`} description={<>{c.openCount} open deals · <Money value={c.open} /> open · <Money value={c.weighted} /> weighted{c.averageOpenDeal && <> · average <Money value={c.averageOpenDeal} /></>}</>} />
          <Table caption={`${c.currency} by stage`} head={<tr>{th('Stage')}{th('Deals', true)}{th('Amount', true)}{th('Weighted', true)}</tr>}>
            {c.byStage.map((s) => (
              <tr key={s.stageId}>
                <th scope="row" className="px-4 py-2 text-left font-normal">{s.stage}</th>
                <td className="px-4 py-2 text-right tabular-nums">{s.count}</td>
                <td className="px-4 py-2 text-right"><Money value={s.amount} /></td>
                <td className="px-4 py-2 text-right"><Money value={s.weighted} /></td>
              </tr>
            ))}
          </Table>
          {c.expectedByMonth.length > 0 && (
            <div className="border-t border-border">
              <p className="px-4 pt-3 text-xs font-medium text-muted">Expected close by month{c.withoutExpectedDate ? ` · ${c.withoutExpectedDate} deal(s) without a date` : ''}</p>
              <Table caption={`${c.currency} by expected month`} head={<tr>{th('Month')}{th('Deals', true)}{th('Amount', true)}{th('Weighted', true)}</tr>}>
                {c.expectedByMonth.map((m) => (
                  <tr key={m.period}>
                    <th scope="row" className="px-4 py-2 text-left font-normal">{m.period}</th>
                    <td className="px-4 py-2 text-right tabular-nums">{m.count}</td>
                    <td className="px-4 py-2 text-right"><Money value={m.amount} /></td>
                    <td className="px-4 py-2 text-right"><Money value={m.weighted} /></td>
                  </tr>
                ))}
              </Table>
            </div>
          )}
        </Card>
      ))}
    </div>
  );
}

function ForecastReport({ data }: { data: ForecastDto }) {
  return (
    <div className="space-y-5">
      <Alert tone="info">
        Forecast = open deals by <strong>expected</strong> close date (unweighted, and weighted by probability). Closed-won = deals won with an <strong>actual</strong> close date in the period. Lost deals count toward neither.
        {data.overdueOpenDeals > 0 && ` ${data.overdueOpenDeals} open deal(s) have an expected close date before this range.`}
      </Alert>
      {!data.currencies.length ? (
        <Card><EmptyState title="Nothing forecast in this range" description="Set expected close dates on open deals to forecast them." /></Card>
      ) : (
        data.currencies.map((c) => (
          <Card key={c.currency}>
            <CardHeader title={`${c.currency} forecast`} description={<>Forecast <Money value={c.totals.forecastUnweighted} /> · weighted <Money value={c.totals.forecastWeighted} /> · closed-won <Money value={c.totals.closedWon} /></>} />
            <Table caption={`${c.currency} forecast by period`} head={<tr>{th('Period')}{th('Open deals', true)}{th('Forecast', true)}{th('Weighted', true)}{th('Won deals', true)}{th('Closed-won', true)}</tr>}>
              {c.rows.map((r) => (
                <tr key={r.period}>
                  <th scope="row" className="px-4 py-2 text-left font-normal">{r.period}</th>
                  <td className="px-4 py-2 text-right tabular-nums">{r.openDeals}</td>
                  <td className="px-4 py-2 text-right"><Money value={r.forecastUnweighted} /></td>
                  <td className="px-4 py-2 text-right"><Money value={r.forecastWeighted} /></td>
                  <td className="px-4 py-2 text-right tabular-nums">{r.wonDeals}</td>
                  <td className="px-4 py-2 text-right font-medium"><Money value={r.closedWon} /></td>
                </tr>
              ))}
            </Table>
          </Card>
        ))
      )}
    </div>
  );
}

function PerformanceReport({ data }: { data: PerformanceDto }) {
  if (!data.reps.length) return <Card><EmptyState title="No deal activity in this range" /></Card>;
  const currencies = [...new Set(data.totals.byCurrency.map((c) => c.currency))];
  return (
    <div className="space-y-5">
      <Card>
        <CardHeader title="Rep performance" description={`Deals created and closed ${shortDate(data.range.from)} – ${shortDate(data.range.to)}. Win rate = won ÷ (won + lost). Average cycle needs at least 3 won deals.`} />
        <Table caption="Rep performance" head={<tr>{th('Owner')}{th('Created', true)}{th('Won', true)}{th('Lost', true)}{th('Win rate', true)}{th('Avg. cycle', true)}</tr>}>
          {[...data.reps.map((r) => ({ ...r, key: r.owner?.id ?? 'none', label: r.owner?.name ?? 'Unassigned' })), { ...data.totals, key: 'total', label: 'Total', owner: null }].map((r) => (
            <tr key={r.key} className={cn(r.key === 'total' && 'bg-surface-muted/60 font-medium')}>
              <th scope="row" className="px-4 py-2 text-left font-normal">{r.label}</th>
              <td className="px-4 py-2 text-right tabular-nums">{r.dealsCreated}</td>
              <td className="px-4 py-2 text-right tabular-nums">{r.won}</td>
              <td className="px-4 py-2 text-right tabular-nums">{r.lost}</td>
              <td className="px-4 py-2 text-right tabular-nums">{r.winRate === null ? '—' : `${r.winRate}%`}</td>
              <td className="px-4 py-2 text-right tabular-nums">{r.averageCycleDays === null ? '—' : `${r.averageCycleDays} d`}</td>
            </tr>
          ))}
        </Table>
      </Card>
      {currencies.map((currency) => (
        <Card key={currency}>
          <CardHeader title={`${currency} revenue by owner`} />
          <Table caption={`${currency} revenue by owner`} head={<tr>{th('Owner')}{th('Won revenue', true)}{th('Average won', true)}{th('Open pipeline', true)}{th('Lost value', true)}</tr>}>
            {data.reps.map((r) => {
              const c = r.byCurrency.find((x) => x.currency === currency);
              if (!c) return null;
              return (
                <tr key={r.owner?.id ?? 'none'}>
                  <th scope="row" className="px-4 py-2 text-left font-normal">{r.owner?.name ?? 'Unassigned'}</th>
                  <td className="px-4 py-2 text-right font-medium"><Money value={c.wonRevenue} /></td>
                  <td className="px-4 py-2 text-right"><Money value={c.averageWon} /></td>
                  <td className="px-4 py-2 text-right"><Money value={c.openPipeline} /></td>
                  <td className="px-4 py-2 text-right text-muted"><Money value={c.lostValue} /></td>
                </tr>
              );
            })}
          </Table>
        </Card>
      ))}
    </div>
  );
}

function AttributionReport({ data }: { data: AttributionRevenueDto }) {
  const models = [
    { key: 'ORIGINAL', label: 'Lead attribution (organization model)' },
    { key: 'FIRST_TOUCH', label: 'First touch' },
    { key: 'LAST_TOUCH', label: 'Last touch' },
  ] as const;
  return (
    <div className="space-y-5">
      <Alert tone="info" title="How revenue is attributed">
        <ul className="list-disc space-y-0.5 pl-4">
          {data.notes.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
      </Alert>
      {!data.wonDeals.length ? (
        <Card><EmptyState title="No won deals in this range" /></Card>
      ) : (
        <>
          <Card>
            <CardHeader title="Won revenue by evidence" />
            <Table caption="Won revenue by evidence" head={<tr>{th('Evidence')}{th('Currency')}{th('Deals', true)}{th('Revenue', true)}</tr>}>
              {data.byEvidence.map((e) => (
                <tr key={`${e.evidence}-${e.currency}`}>
                  <th scope="row" className="px-4 py-2 text-left font-normal" title={EVIDENCE_LABELS[e.evidence]?.help}>
                    {EVIDENCE_LABELS[e.evidence]?.label ?? e.evidence}
                    <span className="block text-xs text-muted">{EVIDENCE_LABELS[e.evidence]?.help}</span>
                  </th>
                  <td className="px-4 py-2">{e.currency}</td>
                  <td className="px-4 py-2 text-right tabular-nums">{e.deals}</td>
                  <td className="px-4 py-2 text-right font-medium"><Money value={e.revenue} /></td>
                </tr>
              ))}
            </Table>
          </Card>
          {models.map((m) => {
            const rows = data.byCampaign.filter((r) => r.model === m.key);
            return (
              <Card key={m.key}>
                <CardHeader title={`Revenue by campaign — ${m.label}`} />
                <Table caption={`Revenue by campaign, ${m.label}`} head={<tr>{th('Campaign')}{th('Currency')}{th('Deals', true)}{th('Leads', true)}{th('Revenue', true)}</tr>}>
                  {rows.map((r) => (
                    <tr key={`${r.campaign?.id ?? 'none'}-${r.currency}`}>
                      <th scope="row" className="px-4 py-2 text-left font-normal">
                        {r.campaign ? <Link href={`/campaigns/${r.campaign.id}`} className="hover:text-primary">{r.campaign.name}</Link> : <span className="text-muted">No campaign evidence</span>}
                      </th>
                      <td className="px-4 py-2">{r.currency}</td>
                      <td className="px-4 py-2 text-right tabular-nums">{r.deals}</td>
                      <td className="px-4 py-2 text-right tabular-nums">{r.leads}</td>
                      <td className="px-4 py-2 text-right font-medium"><Money value={r.revenue} /></td>
                    </tr>
                  ))}
                </Table>
              </Card>
            );
          })}
          <Card>
            <CardHeader title="Won revenue by source" />
            <Table caption="Won revenue by source" head={<tr>{th('Source')}{th('Currency')}{th('Deals', true)}{th('Revenue', true)}</tr>}>
              {data.bySourceType.map((s) => (
                <tr key={`${s.source}-${s.currency}`}>
                  <th scope="row" className="px-4 py-2 text-left font-normal">{s.source.startsWith('DEAL_') ? `${dealSourceLabel(s.source.slice(5) as never)} (no lead)` : (LEAD_SOURCE_TYPE_LABELS[s.source as LeadSourceType] ?? s.source)}</th>
                  <td className="px-4 py-2">{s.currency}</td>
                  <td className="px-4 py-2 text-right tabular-nums">{s.deals}</td>
                  <td className="px-4 py-2 text-right font-medium"><Money value={s.revenue} /></td>
                </tr>
              ))}
            </Table>
          </Card>
          <Card>
            <CardHeader title="Won deals" description={data.wonDeals.length >= 200 ? 'Showing the 200 most recent.' : undefined} />
            <Table caption="Won deals" head={<tr>{th('Deal')}{th('Closed')}{th('Evidence')}{th('Campaign')}{th('Amount', true)}</tr>}>
              {data.wonDeals.map((d) => (
                <tr key={d.id}>
                  <th scope="row" className="px-4 py-2 text-left font-normal">
                    <Link href={`/crm/deals/${d.id}`} className="hover:text-primary">{d.title}</Link>
                    <span className="block text-xs text-muted"><RecordLink type="contact" record={d.contact} fallback="" /></span>
                  </th>
                  <td className="whitespace-nowrap px-4 py-2 text-muted">{shortDate(d.actualCloseDate)}</td>
                  <td className="px-4 py-2"><Badge tone={d.evidence === 'VERIFIED' ? 'success' : d.evidence === 'UNKNOWN' ? 'neutral' : d.evidence === 'PARTIAL' ? 'warning' : 'primary'}>{EVIDENCE_LABELS[d.evidence]?.label}</Badge></td>
                  <td className="px-4 py-2 text-muted">{d.campaign?.name ?? '—'}</td>
                  <td className="px-4 py-2 text-right"><Money value={d.amount} /></td>
                </tr>
              ))}
            </Table>
          </Card>
        </>
      )}
    </div>
  );
}
