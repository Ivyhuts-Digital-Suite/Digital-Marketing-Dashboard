'use client';

import type { AnalyseOverviewDto } from '@mp/types';
import { Disclosure } from '@/components/ui/disclosure';
import { Muted } from '@/features/workflow/ui';
import { Empty, MetricCard } from './parts';

/** Headline numbers in three honest groups: what the platforms report, what the CRM recorded, and what connects them. */
export function HealthOverview({ o }: { o: AnalyseOverviewDto }) {
  const { platform, crm, website } = o.health;
  // Daily series exist for spend and conversions only; other metrics get no trend rather than an invented one.
  const series = (currency: string, key: string) => {
    const t = o.performance.trend.find((x) => x.currency === currency);
    if (!t || t.points.length < 2) return undefined;
    return key === 'spend' ? t.points.map((p) => p.spendMicros) : key === 'conversions' ? t.points.map((p) => p.conversions) : undefined;
  };
  if (platform.length === 0 && crm.metrics.length === 0) {
    return <Empty>There are no advertising or CRM numbers for this period yet. See “Data coverage” below for what to connect or fix.</Empty>;
  }
  return (
    <div className="space-y-5">
      {platform.map((g) => {
        // The four that answer "is it working?" come first; reach, clicks and rates are one click away.
        const HEADLINE = ['spend', 'conversions', 'platformLeads', 'cpl'];
        const platformMetrics = g.metrics.filter((m) => m.sourceKind === 'PLATFORM' && HEADLINE.includes(m.key));
        const moreMetrics = g.metrics.filter((m) => m.sourceKind === 'PLATFORM' && !HEADLINE.includes(m.key));
        const linked = g.metrics.filter((m) => m.sourceKind === 'CALCULATED');
        return (
          <div key={g.currency} className="space-y-3">
            <h3 className="text-sm font-semibold">
              Advertising in {g.currency} <span className="font-normal text-muted">· reported by the ad platforms</span>
            </h3>
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              {platformMetrics.map((m) => (
                <MetricCard key={m.key} m={m} trend={series(g.currency, m.key)} />
              ))}
            </div>
            {moreMetrics.length > 0 && (
              <Disclosure summary={`Reach, clicks and click rates (${moreMetrics.length})`}>
                <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
                  {moreMetrics.map((m) => (
                    <MetricCard key={m.key} m={m} trend={series(g.currency, m.key)} />
                  ))}
                </div>
              </Disclosure>
            )}
            <h4 className="text-xs font-medium uppercase tracking-wide text-subtle">Connecting spend to CRM results ({g.currency})</h4>
            <div className="grid gap-3 sm:grid-cols-3">
              {linked.map((m) => (
                <MetricCard key={m.key} m={m} />
              ))}
            </div>
          </div>
        );
      })}
      {platform.length > 1 && <Muted>Each currency is shown on its own and is never added to another. Platform-reported results and CRM records are different measurements.</Muted>}

      {crm.metrics.length > 0 && (
        <div className="space-y-3">
          <h3 className="text-sm font-semibold">
            Your CRM <span className="font-normal text-muted">· individual leads and deals, counted once each</span>
          </h3>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {crm.metrics.map((m) => (
              <MetricCard key={m.key} m={m} />
            ))}
          </div>
          {crm.note && <Muted>{crm.note}</Muted>}
        </div>
      )}
      {!website.available && <p className="text-xs text-subtle">Website traffic: {website.reason}</p>}
    </div>
  );
}
