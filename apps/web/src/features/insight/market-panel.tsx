'use client';

import Link from 'next/link';
import { useState } from 'react';
import { PERMISSIONS, provenanceNote } from '@mp/shared';
import { Select } from '@/components/ui/form';
import { Badge } from '@/components/ui/primitives';
import { Panel } from '@/features/blogs/ui';
import { useWorkspace } from '@/lib/session';
import { day, useInsightMarket } from './api';

const n = (v: number | null) => (v === null ? '—' : v.toLocaleString());

/** Ivyhuts market intelligence on the Discover stage: what was observed, what is suggested, and how old the data is. */
export function InsightMarketPanel() {
  const { can } = useWorkspace();
  const [country, setCountry] = useState('');
  const all = useInsightMarket('');
  const q = useInsightMarket(country);
  if (!can(PERMISSIONS.INTELLIGENCE_READ) || !q.data) return null;
  const m = q.data;
  if (!m.connected) {
    return (
      <Panel title="Ivyhuts market intelligence">
        <p className="text-sm text-muted">{m.reason}{can(PERMISSIONS.SETTINGS_SERVICES_MANAGE) && <> <Link href="/workspace/service-settings" className="font-medium text-primary hover:underline">Open integration settings</Link></>}</p>
      </Panel>
    );
  }
  const capture = m.freshness.find((f) => f.dataset === 'market-insights') ?? m.freshness[0];
  const stale = m.freshness.some((f) => f.stale);
  const trend = m.trend.filter((t) => t.soldOutPercentage !== null);
  return (
    <Panel
      title="Ivyhuts market intelligence"
      description={capture ? `Ivyhuts Insight · source captured ${day(capture.sourceCapturedAt)} · copied ${day(capture.syncedAt)}` : 'Ivyhuts Insight'}
      action={(
        <span className="flex flex-wrap items-center gap-2">
          {stale && <Badge tone="warning">Some data is stale</Badge>}
          <Select aria-label="Country" value={country} onChange={(e) => setCountry(e.target.value)}>
            <option value="">All countries</option>
            {all.data?.countries.map((c) => <option key={c.country} value={c.country}>{c.country}</option>)}
          </Select>
        </span>
      )}
    >
      {m.totals && <p className="text-sm">{n(m.totals.totalInventory)} listed items · {n(m.totals.availableInventory)} available · {n(m.totals.soldOutInventory)} sold out{m.totals.soldOutPercentage !== null ? ` (${m.totals.soldOutPercentage}%)` : ''}</p>}
      {trend.length > 1 && <p className="mt-1 text-xs text-muted">Sold-out share: {trend[0]!.soldOutPercentage}% on {trend[0]!.date}, {trend.at(-1)!.soldOutPercentage}% on {trend.at(-1)!.date}.</p>}

      {m.opportunities.length > 0 && (
        <ul className="mt-3 grid gap-2 md:grid-cols-2">
          {m.opportunities.slice(0, 6).map((o) => (
            <li key={o.title} className="rounded-xl border border-border p-3 text-sm">
              <p className="font-medium">{o.title}</p>
              <p className="mt-1"><span className="text-xs font-medium text-muted">Observed: </span>{o.observed}</p>
              <p className="mt-0.5"><span className="text-xs font-medium text-muted">Suggestion: </span>{o.suggestion}</p>
              <p className="mt-1 text-xs text-muted">{provenanceNote(o.provenance)}</p>
            </li>
          ))}
        </ul>
      )}

      {m.cities.length > 0 && (
        <div className="mt-3 overflow-x-auto">
          <table className="w-full min-w-[32rem] text-left text-sm">
            <caption className="pb-1 text-left text-xs font-medium text-muted">Cities with the most available listings</caption>
            <thead className="text-xs text-muted"><tr><th className="py-1 pr-3 font-medium">City</th><th className="py-1 pr-3 font-medium">Available</th><th className="py-1 pr-3 font-medium">Sold out</th><th className="py-1 font-medium">Average asking price</th></tr></thead>
            <tbody>
              {m.cities.slice(0, 8).map((c) => (
                <tr key={`${c.country}-${c.city}-${c.currency}`} className="border-t border-border">
                  <td className="py-1.5 pr-3">{c.city}<span className="text-xs text-muted"> {c.country}</span></td>
                  <td className="py-1.5 pr-3">{n(c.availableInventory)}</td>
                  <td className="py-1.5 pr-3">{c.soldOutRate === null ? '—' : `${Math.round(c.soldOutRate * 100)}%`}</td>
                  <td className="py-1.5">{c.avgAskingPrice === null || !c.currency ? '—' : `${c.currency}${Math.round(c.avgAskingPrice).toLocaleString()}`}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {m.postcodes.length > 0 && <p className="mt-2 text-xs"><span className="font-medium text-muted">Postcodes with the most sold-out listings: </span>{m.postcodes.slice(0, 5).map((p) => `${p.postcode} (${n(p.soldOutInventory)})`).join(', ')}</p>}
      <ul className="mt-3 list-disc space-y-0.5 border-t border-border pt-2 pl-4 text-xs text-muted">{m.caveats.map((c) => <li key={c}>{c}</li>)}</ul>
    </Panel>
  );
}
