'use client';

import { Lock, Route } from 'lucide-react';
import { useState } from 'react';
import type { MetricKey } from '@mp/shared';
import type { FunnelRowDto, InsightsFunnelDto, InsightsTrendsDto } from '@mp/types';
import { useWorkspace } from '@/lib/session';
import { PageContainer, PageHeader } from '@/components/layout/page';
import { Input, Select } from '@/components/ui/form';
import { Alert, Badge, Card, CardHeader } from '@/components/ui/primitives';
import { EmptyState, ErrorState, TableSkeleton } from '@/components/ui/states';
import { dateTimeShort, MoneyList, todayIso } from '@/features/crm/presentation';
import { formatCount, formatMoney, formatPercent, PROVIDER_LABELS } from '@/features/analytics/format';
import { TrendLineChart } from '@/features/analytics/charts';
import { useAi } from '@/features/ai/api';

const shift = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const NA = <span className="text-muted">unavailable</span>;

export function useRange(initialDays = 30) {
  const [range, setRange] = useState(() => ({ from: shift(todayIso(), -initialDays), to: shift(todayIso(), -1) }));
  const picker = (
    <div className="flex flex-wrap items-end gap-3">
      <label className="flex flex-col gap-1">
        <span className="text-xs font-medium text-muted">Quick range</span>
        <Select aria-label="Quick range" className="w-40" defaultValue={String(initialDays)} onChange={(e) => setRange({ from: shift(todayIso(), -Number(e.target.value)), to: shift(todayIso(), -1) })}>
          <option value="7">Last 7 days</option>
          <option value="30">Last 30 days</option>
          <option value="90">Last 90 days</option>
          <option value="180">Last 180 days</option>
        </Select>
      </label>
      <label className="flex flex-col gap-1"><span className="text-xs font-medium text-muted">From</span><Input type="date" className="w-40" value={range.from} onChange={(e) => setRange({ ...range, from: e.target.value })} /></label>
      <label className="flex flex-col gap-1"><span className="text-xs font-medium text-muted">To</span><Input type="date" className="w-40" value={range.to} onChange={(e) => setRange({ ...range, to: e.target.value })} /></label>
    </div>
  );
  return { range, picker };
}

function FunnelTable({ rows, caption, labelHeader, showCrm }: { rows: FunnelRowDto[]; caption: string; labelHeader: string; showCrm: boolean }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[60rem] text-sm">
        <caption className="sr-only">{caption}</caption>
        <thead className="border-b border-border text-left text-xs text-muted">
          <tr>
            <th scope="col" className="px-5 py-2 font-medium">{labelHeader}</th>
            <th scope="col" className="px-3 py-2 text-right font-medium">Spend</th>
            <th scope="col" className="px-3 py-2 text-right font-medium">Clicks</th>
            <th scope="col" className="px-3 py-2 text-right font-medium" title="Reported by the ad platform">Platform conv.</th>
            <th scope="col" className="px-3 py-2 text-right font-medium" title="Reported by the ad platform">Platform leads</th>
            {showCrm && <>
              <th scope="col" className="border-l border-border px-3 py-2 text-right font-medium">CRM leads</th>
              <th scope="col" className="px-3 py-2 text-right font-medium">Qualified</th>
              <th scope="col" className="px-3 py-2 text-right font-medium">Won deals</th>
              <th scope="col" className="px-3 py-2 text-right font-medium">Won revenue</th>
              <th scope="col" className="px-3 py-2 text-right font-medium">Cost / CRM lead</th>
              <th scope="col" className="px-5 py-2 text-right font-medium">Revenue / spend</th>
            </>}
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {rows.map((r) => (
            <tr key={r.key}>
              <th scope="row" className="px-5 py-2 text-left font-normal">{r.label}<span className="block text-xs text-muted">{r.provider ? PROVIDER_LABELS[r.provider] : ''} {r.currency}</span></th>
              <td className="px-3 py-2 text-right tabular-nums">{formatMoney(r.ads.spendMicros, r.currency)}</td>
              <td className="px-3 py-2 text-right tabular-nums">{formatCount(r.ads.clicks)}</td>
              <td className="px-3 py-2 text-right tabular-nums">{formatCount(r.ads.platformConversions)}</td>
              <td className="px-3 py-2 text-right tabular-nums">{r.ads.platformLeads === null ? NA : formatCount(r.ads.platformLeads)}</td>
              {showCrm && <>
                <td className="border-l border-border px-3 py-2 text-right tabular-nums">{r.crm ? formatCount(r.crm.leads) : NA}{r.derived.crmToPlatformLeadRatio !== null && <span className="block text-xs text-muted">{r.derived.crmToPlatformLeadRatio}% of platform</span>}</td>
                <td className="px-3 py-2 text-right tabular-nums">{r.crm ? formatCount(r.crm.qualified) : NA}</td>
                <td className="px-3 py-2 text-right tabular-nums">{r.crm ? formatCount(r.crm.wonDeals) : NA}</td>
                <td className="px-3 py-2 text-right tabular-nums">{r.crm ? <MoneyList values={r.crm.wonRevenue} /> : NA}</td>
                <td className="px-3 py-2 text-right tabular-nums">{r.derived.costPerCrmLeadMicros === null ? NA : formatMoney(r.derived.costPerCrmLeadMicros, r.currency)}</td>
                <td className="px-5 py-2 text-right tabular-nums">{r.derived.crmRevenuePerSpend === null ? NA : `${r.derived.crmRevenuePerSpend.toFixed(2)}×`}</td>
              </>}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const TREND_METRICS: Array<{ value: string; label: string; key: MetricKey }> = [
  { value: 'spend', label: 'Spend', key: 'spend' },
  { value: 'clicks', label: 'Clicks', key: 'clicks' },
  { value: 'conversions', label: 'Platform conversions', key: 'conversions' },
  { value: 'leads', label: 'Platform leads', key: 'leads' },
  { value: 'cpl', label: 'Cost per platform lead', key: 'cpl' },
  { value: 'ctr', label: 'CTR', key: 'ctr' },
  { value: 'cpc', label: 'CPC', key: 'cpc' },
  { value: 'crm_leads', label: 'CRM leads', key: 'leads' },
];
const SERIES_COLORS = ['var(--chart-google)', 'var(--chart-meta)', 'var(--primary)'];

function TrendsCard({ range }: { range: { from: string; to: string } }) {
  const [metric, setMetric] = useState('spend');
  const q = useAi<InsightsTrendsDto>(`/insights/trends?from=${range.from}&to=${range.to}&metric=${metric}`, 'insights:read', { keepPrevious: true });
  const def = TREND_METRICS.find((m) => m.value === metric)!;
  return (
    <Card className="mb-5">
      <CardHeader
        title="Trends and anomalies"
        description="Daily values per currency. Anomalies are days far outside the recent pattern."
        action={<Select aria-label="Metric" className="w-52" value={metric} onChange={(e) => setMetric(e.target.value)}>{TREND_METRICS.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}</Select>}
      />
      <div className="space-y-4 px-5 py-4">
        {q.isPending ? <TableSkeleton rows={3} /> : q.isError ? <ErrorState error={q.error} /> : !q.data.series.length ? (
          <p className="text-sm text-muted">{q.data.notes.join(' ') || 'No data in this range.'}</p>
        ) : (
          q.data.series.map((s, i) => (
            <div key={s.currency ?? 'crm'}>
              <h3 className="mb-1 text-sm font-medium">{s.currency ?? 'CRM'}</h3>
              <TrendLineChart
                rows={s.points.map((p) => ({ bucket: p.day, label: p.day.slice(5), value: p.value }))}
                series={[{ key: 'value', label: `${def.label}${s.currency ? ` (${s.currency})` : ''}`, color: SERIES_COLORS[i % SERIES_COLORS.length]! }]}
                metric={def.key}
                currency={s.currency ?? 'USD'}
                caption={`${def.label} per day${s.currency ? ` in ${s.currency}` : ''}`}
              />
            </div>
          ))
        )}
        {q.data && q.data.anomalies.length > 0 && (
          <div>
            <h3 className="text-sm font-semibold">Detected anomalies</h3>
            <ul className="mt-1 space-y-1 text-sm">
              {q.data.anomalies.map((a, i) => (
                <li key={i}><Badge tone="warning">{a.direction === 'up' ? 'Spike' : 'Drop'}</Badge> {a.day}{a.currency ? ` (${a.currency})` : ''}: {fmt(q.data.unit, a.value, a.currency)} vs typical {fmt(q.data.unit, a.expected, a.currency)} (z = {a.score})</li>
              ))}
            </ul>
          </div>
        )}
        {q.data && <p className="text-xs text-muted">{q.data.method}</p>}
      </div>
    </Card>
  );
}

function fmt(unit: InsightsTrendsDto['unit'], v: number, currency: string | null) {
  if (unit === 'currency') return formatMoney(v, currency ?? 'USD');
  if (unit === 'percent') return formatPercent(v);
  return formatCount(v);
}

export function AdvancedAnalyticsPage() {
  const { can } = useWorkspace();
  const { range, picker } = useRange(30);
  const q = useAi<InsightsFunnelDto>(`/insights/funnel?from=${range.from}&to=${range.to}&compare=true`, 'insights:read', { keepPrevious: true });
  if (!can('insights:read')) {
    return <PageContainer><PageHeader title="Advanced Analytics" /><Card><EmptyState icon={Lock} title="You don't have access to advanced analytics" description="Ask an administrator for a role that includes it." /></Card></PageContainer>;
  }
  const f = q.data;
  const showCrm = Boolean(f && f.crmScope !== 'NONE');
  return (
    <PageContainer className="max-w-375">
      <PageHeader title="Advanced Analytics" description="Advertising spend connected with CRM leads, deals and won revenue where attribution evidence exists. Platform-reported results and CRM outcomes are shown side by side, never merged." />
      <Card className="mb-5"><div className="px-5 py-4">{picker}</div></Card>
      {q.isPending ? <Card><TableSkeleton rows={5} /></Card> : q.isError ? <Card><ErrorState error={q.error} /></Card> : f ? (
        <>
          {f.crmScope === 'OWN' && <Alert tone="info" className="mb-4">CRM figures include only the records you own or that were shared with you, so cost per CRM outcome is not shown.</Alert>}
          {!f.adsAvailable && <Alert tone="info" className="mb-4">Advertising data is not shown: your role has no access to campaigns.</Alert>}
          {f.byCurrency.length > 0 && (
            <div className="mb-5 grid gap-3 md:grid-cols-2">
              {f.byCurrency.map((c) => (
                <Card key={c.currency}>
                  <CardHeader title={`${c.currency} accounts`} description={f.comparison ? `vs ${f.comparison.from} – ${f.comparison.to}` : undefined} />
                  <dl className="grid grid-cols-2 gap-3 px-5 py-4 text-sm sm:grid-cols-3">
                    {[
                      ['Spend', formatMoney(c.current.ads.spendMicros, c.currency), c.previous ? formatMoney(c.previous.ads.spendMicros, c.currency) : null],
                      ['Platform leads', c.current.ads.platformLeads === null ? 'unavailable' : formatCount(c.current.ads.platformLeads), c.previous ? (c.previous.ads.platformLeads === null ? 'unavailable' : formatCount(c.previous.ads.platformLeads)) : null],
                      ...(showCrm ? [
                        ['CRM leads', c.current.crm ? formatCount(c.current.crm.leads) : 'unavailable', c.previous?.crm ? formatCount(c.previous.crm.leads) : null],
                        ['Won deals', c.current.crm ? formatCount(c.current.crm.wonDeals) : 'unavailable', c.previous?.crm ? formatCount(c.previous.crm.wonDeals) : null],
                        ['Cost / CRM lead', c.current.derived.costPerCrmLeadMicros === null ? 'unavailable' : formatMoney(c.current.derived.costPerCrmLeadMicros, c.currency), c.previous?.derived.costPerCrmLeadMicros ? formatMoney(c.previous.derived.costPerCrmLeadMicros, c.currency) : null],
                      ] : []),
                    ].map(([label, cur, prev]) => (
                      <div key={label as string}><dt className="text-xs text-muted">{label}</dt><dd className="text-lg font-semibold tabular-nums">{cur}</dd>{prev !== null && <dd className="text-xs text-muted">previous {prev}</dd>}</div>
                    ))}
                  </dl>
                </Card>
              ))}
            </div>
          )}
          <TrendsCard range={range} />
          {f.adsAvailable && (
            <>
              <Card className="mb-5">
                <CardHeader title="By platform" />
                {f.byProvider.length ? <FunnelTable rows={f.byProvider} caption="Funnel by platform" labelHeader="Platform" showCrm={showCrm} /> : <EmptyState icon={Route} title="No advertising data in this range" description="Connect and sync Google Ads or Meta accounts to see spend." />}
              </Card>
              <Card className="mb-5">
                <CardHeader title="By campaign" description="Top 100 by spend, plus campaigns with CRM outcomes." />
                {f.byCampaign.length ? <FunnelTable rows={f.byCampaign} caption="Funnel by campaign" labelHeader="Campaign" showCrm={showCrm} /> : <EmptyState title="No campaigns with spend or CRM outcomes in this range" />}
              </Card>
            </>
          )}
          {showCrm && (
            <div className="mb-5 grid gap-5 lg:grid-cols-2">
              <Card>
                <CardHeader title="By attributed channel" description="CRM leads and won deals by the channel in the lead’s attribution." />
                {f.byChannel.length ? (
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm">
                      <caption className="sr-only">CRM outcomes by channel</caption>
                      <thead className="border-b border-border text-left text-xs text-muted"><tr><th scope="col" className="px-5 py-2 font-medium">Channel</th><th scope="col" className="px-3 py-2 text-right font-medium">Leads</th><th scope="col" className="px-3 py-2 text-right font-medium">Qualified</th><th scope="col" className="px-3 py-2 text-right font-medium">Won</th><th scope="col" className="px-5 py-2 text-right font-medium">Revenue</th></tr></thead>
                      <tbody className="divide-y divide-border">{f.byChannel.map((c) => <tr key={c.channel}><th scope="row" className="px-5 py-2 text-left font-normal">{c.channel.toLowerCase().replace(/_/g, ' ')}</th><td className="px-3 py-2 text-right tabular-nums">{c.crm.leads}</td><td className="px-3 py-2 text-right tabular-nums">{c.qualifiedRate === null ? NA : `${c.qualifiedRate}%`}</td><td className="px-3 py-2 text-right tabular-nums">{c.crm.wonDeals}</td><td className="px-5 py-2 text-right"><MoneyList values={c.crm.wonRevenue} /></td></tr>)}</tbody>
                    </table>
                  </div>
                ) : <EmptyState title="No leads in this range" />}
              </Card>
              {f.unattributed && (
                <Card>
                  <CardHeader title="Without campaign evidence" description="Never distributed across campaigns." />
                  <dl className="grid grid-cols-3 gap-3 px-5 py-4 text-sm">
                    <div><dt className="text-xs text-muted">Leads</dt><dd className="text-lg font-semibold tabular-nums">{f.unattributed.leads}</dd></div>
                    <div><dt className="text-xs text-muted">Won deals</dt><dd className="text-lg font-semibold tabular-nums">{f.unattributed.wonDeals}</dd></div>
                    <div><dt className="text-xs text-muted">Won revenue</dt><dd className="font-semibold"><MoneyList values={f.unattributed.wonRevenue} /></dd></div>
                  </dl>
                </Card>
              )}
            </div>
          )}
          <Alert tone="info" title="Definitions">
            <ul className="list-disc pl-4">{f.notes.map((n) => <li key={n}>{n}</li>)}</ul>
            <p className="mt-1 text-xs">Computed {dateTimeShort(f.dataFreshness.computedAt)}{f.dataFreshness.adsSyncedAt ? ` · ads data synced ${dateTimeShort(f.dataFreshness.adsSyncedAt)}` : ''}</p>
          </Alert>
        </>
      ) : null}
    </PageContainer>
  );
}
