'use client';

import Link from 'next/link';
import { useState } from 'react';
import type { AnalyseCampaignDto, AnalyseOverviewDto } from '@mp/types';
import { Badge } from '@/components/ui/primitives';
import { Donut } from '@/components/ui/donut';
import { Funnel as FunnelChart } from '@/components/ui/funnel';
import { Segmented } from '@/components/ui/tabs';
import { BarList, TrendLineChart, type TrendRow } from '@/features/analytics/charts';
import { formatCount, formatMoney, formatPercent } from '@/features/analytics/format';
import { Muted, Panel } from '@/features/workflow/ui';
import { Empty } from './parts';

const money = (v: number | null, c: string) => (v === null ? '—' : formatMoney(v, c, { compact: true }));
const dayLabel = (day: string) => new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' }).format(new Date(`${day}T00:00:00`));
const VERDICT = {
  BEST: { label: 'Efficient', tone: 'success' },
  WEAK: { label: 'Costly', tone: 'warning' },
  NO_RESULTS: { label: 'No results recorded', tone: 'danger' },
  NEUTRAL: null,
} as const;

function Channels({ o, provider, onProvider }: { o: AnalyseOverviewDto; provider: string | null; onProvider: (p: string | null) => void }) {
  const { channels } = o.performance;
  if (!channels.length) return <Muted>No channel spend in this period.</Muted>;
  const currencies = [...new Set(channels.map((c) => c.currency))];
  return (
    <div className="space-y-5">
      {currencies.map((cur) => {
        const rows = channels.filter((c) => c.currency === cur);
        return (
          <div key={cur} className="space-y-3">
            <Donut
              caption={`Spend by channel in ${cur}`}
              selected={provider}
              onSelect={onProvider}
              segments={rows.map((c) => ({ key: c.provider, label: c.label, value: c.spendMicros, display: money(c.spendMicros, cur), color: c.provider === 'GOOGLE_ADS' ? 'var(--chart-google)' : 'var(--chart-meta)' }))}
              center={
                <>
                  <span className="text-[11px] text-muted">Total in {cur}</span>
                  <span className="text-base font-semibold tabular-nums text-foreground">{money(rows.reduce((n, c) => n + c.spendMicros, 0), cur)}</span>
                </>
              }
            />
            <div className="overflow-x-auto">
              <table className="w-full min-w-120 text-sm">
                <caption className="sr-only">Channel results in {cur}</caption>
                <thead className="text-xs text-muted">
                  <tr>
                    <th scope="col" className="py-1.5 pr-3 text-left font-medium">Channel</th>
                    <th scope="col" className="px-2 py-1.5 text-right font-medium">Spend change</th>
                    <th scope="col" className="px-2 py-1.5 text-right font-medium">Clicks</th>
                    <th scope="col" className="px-2 py-1.5 text-right font-medium">Click rate</th>
                    <th scope="col" className="px-2 py-1.5 text-right font-medium">Conversions</th>
                    <th scope="col" className="py-1.5 pl-2 text-right font-medium">Cost per lead</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {rows.map((c) => (
                    <tr key={c.provider}>
                      <th scope="row" className="py-2 pr-3 text-left font-medium">{c.label}</th>
                      <td className="px-2 py-2 text-right tabular-nums">{c.spendChangePct === null ? <span className="text-subtle">no comparison</span> : `${c.spendChangePct > 0 ? '+' : ''}${c.spendChangePct}%`}</td>
                      <td className="px-2 py-2 text-right tabular-nums">{formatCount(c.clicks)}</td>
                      <td className="px-2 py-2 text-right tabular-nums">{formatPercent(c.ctr, 1)}</td>
                      <td className="px-2 py-2 text-right tabular-nums">{formatCount(c.conversions)}</td>
                      <td className="py-2 pl-2 text-right tabular-nums">{money(c.cplMicros, cur)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        );
      })}
    </div>
  );
}

function Campaigns({ list: full, provider, onClear }: { list: AnalyseCampaignDto[]; provider: string | null; onClear: () => void }) {
  const [all, setAll] = useState(false);
  const list = provider ? full.filter((c) => c.provider === provider) : full;
  if (!full.length) return <Muted>No campaign spend in this period.</Muted>;
  const rows = all ? list : list.slice(0, 8);
  const hasCrm = list.some((c) => c.crmLeads !== null);
  return (
    <div className="space-y-2">
      {provider && (
        <p className="flex flex-wrap items-center gap-2 text-sm">
          <Badge tone="primary">Showing {provider === 'GOOGLE_ADS' ? 'Google Ads' : 'Meta Ads'} only</Badge>
          <button type="button" onClick={onClear} className="text-xs font-medium text-primary hover:underline">Show all channels</button>
        </p>
      )}
      <div className="overflow-x-auto">
        <table className="w-full min-w-160 text-sm">
          <caption className="sr-only">Campaign performance, largest spend first</caption>
          <thead className="text-xs text-muted">
            <tr>
              <th scope="col" className="py-1.5 pr-3 text-left font-medium">Campaign</th>
              <th scope="col" className="px-2 py-1.5 text-right font-medium">Spend</th>
              <th scope="col" className="px-2 py-1.5 text-right font-medium">Share</th>
              <th scope="col" className="px-2 py-1.5 text-right font-medium">Conversions</th>
              <th scope="col" className="px-2 py-1.5 text-right font-medium">Platform leads</th>
              {hasCrm && <th scope="col" className="px-2 py-1.5 text-right font-medium">CRM leads linked</th>}
              {hasCrm && <th scope="col" className="px-2 py-1.5 text-right font-medium">Cost per qualified</th>}
              <th scope="col" className="py-1.5 pl-2 text-left font-medium">Assessment</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {rows.map((c) => {
              const v = VERDICT[c.verdict];
              return (
                <tr key={`${c.id ?? c.name}-${c.currency}`}>
                  <th scope="row" className="max-w-56 py-2 pr-3 text-left font-medium">
                    <Link href={c.href} className="block truncate hover:underline">{c.name}</Link>
                    <span className="text-xs font-normal text-subtle">{c.provider === 'GOOGLE_ADS' ? 'Google Ads' : c.provider === 'META_ADS' ? 'Meta Ads' : ''} · {c.currency}</span>
                  </th>
                  <td className="px-2 py-2 text-right tabular-nums">{money(c.spendMicros, c.currency)}</td>
                  <td className="px-2 py-2 text-right tabular-nums">{c.spendSharePct === null ? '—' : `${c.spendSharePct}%`}</td>
                  <td className="px-2 py-2 text-right tabular-nums">{formatCount(c.conversions)}</td>
                  <td className="px-2 py-2 text-right tabular-nums">{c.platformLeads === null ? <span className="text-subtle" title="This campaign does not report lead conversions">not tracked</span> : formatCount(c.platformLeads)}</td>
                  {hasCrm && <td className="px-2 py-2 text-right tabular-nums">{c.crmLeads === null ? '—' : formatCount(c.crmLeads)}</td>}
                  {hasCrm && <td className="px-2 py-2 text-right tabular-nums">{money(c.costPerQualifiedMicros, c.currency)}</td>}
                  <td className="py-2 pl-2">{v ? <Badge tone={v.tone}>{v.label}</Badge> : <span className="text-xs text-subtle">—</span>}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {list.length > 8 && (
        <button type="button" className="text-xs font-medium text-primary hover:underline" onClick={() => setAll((x) => !x)}>
          {all ? 'Show fewer campaigns' : `Show all ${list.length} campaigns`}
        </button>
      )}
      <p className="text-xs text-subtle">“Assessment” compares each campaign with the others in the same currency using one consistent measure. “CRM leads linked” counts only leads that store evidence pointing at the campaign.</p>
    </div>
  );
}

function Funnel({ o }: { o: AnalyseOverviewDto }) {
  const f = o.performance.funnel;
  if (!f.available || !f.current) return <Muted>{f.reason ?? 'CRM data is not available.'}</Muted>;
  const c = f.current;
  const p = f.previous;
  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <div className="space-y-3">
        <FunnelChart
          caption="Lead funnel for the period"
          steps={[
            { key: 'leads', label: 'Leads received', value: c.leads, hint: p && p.leads > 0 ? `Was ${p.leads} in the previous period` : 'People who enquired' },
            { key: 'qualified', label: 'Qualified', value: c.qualified, hint: p && p.qualified > 0 ? `Was ${p.qualified} in the previous period` : 'Judged a genuine opportunity' },
            { key: 'won', label: 'Won deals', value: c.won, hint: p && p.won > 0 ? `Was ${p.won} in the previous period` : 'Closed as won in this period' },
          ]}
        />
        {c.disqualified > 0 && <p className="text-xs text-muted">{c.disqualified} lead{c.disqualified === 1 ? ' was' : 's were'} marked as not a fit.</p>}
        <dl className="grid grid-cols-2 gap-3 text-sm">
          <div>
            <dt className="text-xs text-muted">Leads that became qualified</dt>
            <dd className="font-semibold tabular-nums">{f.leadToQualifiedPct === null ? <span className="text-subtle" title="Needs at least 5 leads">Not enough leads</span> : `${f.leadToQualifiedPct}%`}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted">Won deals per qualified lead</dt>
            <dd className="font-semibold tabular-nums">{f.qualifiedToWonPct === null ? <span className="text-subtle" title="Needs at least 5 qualified leads">Not enough qualified leads</span> : `${f.qualifiedToWonPct}%`}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted">Linked to a campaign</dt>
            <dd className="font-semibold tabular-nums">{f.attributedLeads ?? 0}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted">Without campaign evidence</dt>
            <dd className="font-semibold tabular-nums">{f.unattributedLeads ?? 0}</dd>
          </div>
        </dl>
        <p className="text-xs text-subtle">Leads are counted by the day they were received and deals by the day they closed, so “won per qualified lead” is a ratio for the period, not the fate of one group of leads.</p>
      </div>
      <div className="space-y-2">
        <h4 className="text-sm font-medium">Where leads come from</h4>
        <BarList caption="CRM leads by source" emptyText="No leads in this period." items={f.bySource.map((s) => ({ key: s.channel, label: s.label, value: s.leads, display: `${s.leads} leads · ${s.qualified} qualified · ${s.won} won` }))} />
      </div>
    </div>
  );
}

function Trends({ o }: { o: AnalyseOverviewDto }) {
  const { trend } = o.performance;
  const [metric, setMetric] = useState<'spend' | 'conversions'>('spend');
  if (!trend.length) return <Muted>No daily data in this period.</Muted>;
  return (
    <div className="space-y-5">
      <Segmented label="Chart" value={metric} onChange={(v) => setMetric(v as 'spend' | 'conversions')} options={[{ value: 'spend', label: 'What you spent' }, { value: 'conversions', label: 'Results reported' }]} />
      {trend.map((t) => {
        const rows: TrendRow[] = t.points.map((p) => ({ bucket: p.day, label: dayLabel(p.day), v: metric === 'spend' ? p.spendMicros : p.conversions }));
        return (
          <div key={t.currency}>
            <h4 className="mb-1 text-sm font-medium">{metric === 'spend' ? `Daily spend (${t.currency})` : `Daily results reported by ${t.currency} ad accounts`}</h4>
            <TrendLineChart rows={rows} series={[{ key: 'v', label: metric === 'spend' ? 'Spend' : 'Results', color: 'var(--chart-1)' }]} metric={metric} currency={t.currency} caption={`${metric === 'spend' ? 'Daily spend' : 'Daily conversions'} in ${t.currency}`} />
          </div>
        );
      })}
    </div>
  );
}

function Changes({ o }: { o: AnalyseOverviewDto }) {
  const { changes } = o.performance;
  if (!changes.length) return <Muted>No large changes compared with the previous period, or there is not enough data in both periods to compare.</Muted>;
  return (
    <ul className="divide-y divide-border">
      {changes.map((c) => (
        <li key={`${c.scope}-${c.label}-${c.metric}`} className="flex flex-wrap items-baseline justify-between gap-2 py-2 text-sm first:pt-0 last:pb-0">
          <span>
            <span className="font-medium">{c.label}</span> <span className="text-muted">· {c.metric}{c.currency ? ` (${c.currency})` : ''}</span>
          </span>
          <span className="tabular-nums text-muted">
            {c.unit === 'money' && c.currency ? formatMoney(c.previous, c.currency, { compact: true }) : formatCount(c.previous)} → {c.unit === 'money' && c.currency ? formatMoney(c.current, c.currency, { compact: true }) : formatCount(c.current)}{' '}
            <Badge tone={c.direction === 'UP' ? 'primary' : 'warning'}>{c.changePct > 0 ? '+' : ''}{c.changePct}%</Badge>
          </span>
        </li>
      ))}
    </ul>
  );
}

export function PerformanceAnalysis({ o }: { o: AnalyseOverviewDto }) {
  const p = o.performance;
  // Choosing a channel in the donut narrows the campaign table to it.
  const [provider, setProvider] = useState<string | null>(null);
  if (!p.channels.length && !p.funnel.available) return <Empty>Performance analysis appears here once advertising or CRM data is available.</Empty>;
  return (
    <div className="space-y-4">
      <div className="grid gap-4 xl:grid-cols-2">
        <Panel title="Advertising channels" description="Spend and results per platform. Currencies are kept apart.">
          <Channels o={o} provider={provider} onProvider={setProvider} />
        </Panel>
        <Panel title="What changed" description="Larger movements compared with the previous equal period">
          <Changes o={o} />
        </Panel>
      </div>
      <Panel title="Campaigns" description="Where the money went and what it produced">
        <Campaigns list={p.campaigns} provider={provider} onClear={() => setProvider(null)} />
      </Panel>
      <Panel title="From enquiry to sale" description="CRM leads, qualification and won deals">
        <Funnel o={o} />
      </Panel>
      <Panel title="Trends" description="Day by day across the period">
        <Trends o={o} />
      </Panel>
    </div>
  );
}
