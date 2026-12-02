'use client';

import Link from 'next/link';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Sparkles } from 'lucide-react';
import { PERMISSIONS, RECOMMENDATION_LIMITS, RECOMMENDATION_OBJECTIVE_INFO, RECOMMENDATION_OBJECTIVES, type RecommendationObjective } from '@mp/shared';
import type { MarketRecommendationDto, MarketRecommendationsDto, MarketReportDto } from '@mp/types';
import { Button } from '@/components/ui/button';
import { Alert, Badge } from '@/components/ui/primitives';
import { Panel } from '@/features/blogs/ui';
import { apiRequest } from '@/lib/api-client';
import { orgKey, useWorkspace } from '@/lib/session';
import { configurationFor, discoveryHref, type RecommendedConfiguration } from './configuration';
import { day } from './api';

const n = (v: number | null) => (v === null ? '—' : Math.round(v).toLocaleString('en'));
const MAX_COUNTRIES = 5;

export function useRecommendations() {
  const { organization, can } = useWorkspace();
  return useQuery({
    queryKey: orgKey(organization.id, 'insight', 'recommendations'),
    queryFn: () => apiRequest<MarketRecommendationsDto>('/ivyhuts-insight/recommendations', { organizationId: organization.id }),
    enabled: can(PERMISSIONS.INTELLIGENCE_READ),
  });
}

interface ActionProps {
  /** On an objective's own page the recommendation is for that objective. */
  objective?: RecommendationObjective | undefined;
  /** Fills the form on this page. Without it, links open the objective's discovery with the form filled. */
  onUse?: ((c: RecommendedConfiguration) => void) | undefined;
}

function Actions({ r, countries, objective, onUse }: ActionProps & { r: Pick<MarketRecommendationDto, 'destination' | 'cities' | 'intake' | 'markets'>; countries: string[] }) {
  const configuration = configurationFor(r, countries);
  const disabled = !countries.length;
  if (onUse) return <Button size="sm" disabled={disabled} onClick={() => onUse(configuration)}><Sparkles className="size-3.5" aria-hidden />Use this configuration</Button>;
  if (disabled) return <p className="text-xs text-muted">Choose countries in the report to start.</p>;
  return (
    <div className="flex flex-wrap gap-x-3 gap-y-1">
      {(objective ? [objective] : RECOMMENDATION_OBJECTIVES).map((o) => (
        <Link key={o} href={discoveryHref(o, configuration)} className="text-xs font-medium text-primary hover:underline">{RECOMMENDATION_OBJECTIVE_INFO[o].action}</Link>
      ))}
    </div>
  );
}

/** Everything behind one recommendation: every source country, to keep the suggested ones or pick others. */
function Report({ r, objective, onUse }: ActionProps & { r: MarketRecommendationDto }) {
  const { organization } = useWorkspace();
  const q = useQuery({ queryKey: orgKey(organization.id, 'insight', 'report', r.destination), queryFn: () => apiRequest<MarketReportDto>(`/ivyhuts-insight/recommendations/${encodeURIComponent(r.destination)}`, { organizationId: organization.id }) });
  const [picked, setPicked] = useState<string[] | null>(null);
  const [all, setAll] = useState(false);
  if (q.isPending) return <p className="mt-3 text-xs text-muted">Loading the report…</p>;
  if (q.error || !q.data) return <Alert tone="danger" className="mt-3" title={q.error?.message ?? 'The report could not be loaded.'} />;
  const report = q.data;
  const selected = picked ?? r.markets.recommended.map((m) => m.country);
  const rows = all ? report.markets : report.markets.filter((m) => m.inTopSenders || selected.includes(m.country));
  const toggle = (country: string) => setPicked(selected.includes(country) ? selected.filter((c) => c !== country) : [...selected, country].slice(0, MAX_COUNTRIES));
  return (
    <div className="mt-3 border-t border-border pt-3" data-report={report.destination}>
      <p className="text-xs text-muted">Typical intakes: {report.intakes.map((i) => `${i.name} (in about ${i.monthsToStart} month${i.monthsToStart === 1 ? '' : 's'}${i.applicationsOpen ? ', applications open' : ''})`).join(' · ')}</p>
      {report.cities.length > 0 && <p className="mt-1 text-xs text-muted">Cities with available listings: {report.cities.map((c) => `${c.city} (${n(c.available)})`).join(', ')}</p>}
      {report.reason ? <p className="mt-2 text-sm text-warning">{report.reason}</p> : (
        <>
          <p className="mt-2 text-xs text-muted">{report.markets.length} source countries, {n(report.totalStudents)} students in {report.studentYear}. Pick up to {MAX_COUNTRIES}.</p>
          <div className="relative mt-1 max-h-80 overflow-auto">
            <table className="w-full min-w-[32rem] text-left text-sm">
              <caption className="sr-only">Source countries of students in {report.destination}</caption>
              <thead className="sticky top-0 bg-surface text-xs text-muted"><tr><th className="py-1 pr-3 font-medium">Country</th><th className="py-1 pr-3 font-medium">Students</th><th className="py-1 pr-3 font-medium">Income per person (US$)</th><th className="py-1 font-medium">Rank by income</th></tr></thead>
              <tbody>
                {rows.map((m) => (
                  <tr key={m.code} className="border-t border-border">
                    <td className="py-1.5 pr-3"><label className="flex items-center gap-2"><input type="checkbox" checked={selected.includes(m.country)} onChange={() => toggle(m.country)} />{m.country}{m.recommended && <Badge tone="success">Recommended</Badge>}</label></td>
                    <td className="py-1.5 pr-3">{n(m.students)}</td>
                    <td className="py-1.5 pr-3">{n(m.incomePerCapita)}{m.incomeYear && <span className="text-xs text-muted"> {m.incomeYear}</span>}</td>
                    <td className="py-1.5">{m.incomeRank ?? <span className="text-xs text-muted">{m.inTopSenders ? 'No income figure' : `Outside the ${RECOMMENDATION_LIMITS.topSenders} largest`}</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <button type="button" className="mt-1 text-xs font-medium text-primary hover:underline" onClick={() => setAll(!all)}>{all ? 'Show only the largest senders' : `Show all ${report.markets.length} countries`}</button>
          <div className="mt-2 flex flex-wrap items-center gap-3"><span className="text-xs">Selected: {selected.join(', ') || 'none'}</span><Actions r={r} countries={selected} objective={objective} onUse={onUse} /></div>
        </>
      )}
      <p className="mt-2 text-xs text-muted">Sources: {report.sources.map((s, i) => <span key={s.url}>{i > 0 && '; '}<a href={s.url} target="_blank" rel="noreferrer" className="underline">{s.title}</a></span>)}</p>
    </div>
  );
}

function Item({ r, objective, onUse }: ActionProps & { r: MarketRecommendationDto }) {
  const [open, setOpen] = useState(false);
  const recommended = r.markets.recommended;
  return (
    <li className="rounded-xl border border-border p-3" data-destination={r.destination}>
      <div className="flex flex-wrap items-center gap-1.5">
        <h4 className="mr-1 text-sm font-semibold">{r.destination}: {r.intake.name} intake in about {r.intake.monthsToStart} month{r.intake.monthsToStart === 1 ? '' : 's'}</h4>
        {r.near && <Badge tone="primary">Act now</Badge>}
        {r.intake.applicationsOpen && <Badge tone="success">Applications typically open</Badge>}
        {r.intake.status === 'placeholder' && <Badge tone="warning">Unverified dates</Badge>}
        {r.inventory.stale && <Badge tone="warning">Stale inventory</Badge>}
      </div>
      <p className="mt-1 text-xs text-muted">{n(r.inventory.available)} listed items available{r.cities.length ? `, most in ${r.cities.map((c) => c.city).join(', ')}` : ''} · inventory captured {day(r.inventory.capturedAt)}</p>
      {recommended.length ? (
        <p className="mt-2 text-sm"><span className="font-medium">Run it in: </span>{recommended.map((m) => `${m.country} (${n(m.students)} students, income US$${n(m.incomePerCapita)})`).join(' and ')}</p>
      ) : <p className="mt-2 text-sm text-warning">{r.markets.reason ?? 'No source countries could be ranked.'}</p>}
      {objective ? <p className="mt-1 text-sm"><span className="font-medium">Suggested topic: </span>{r.topics[objective]}</p> : <ul className="mt-1 list-disc pl-5 text-xs text-muted"><li>{r.topics.blogs}</li><li>{r.topics.meta}</li></ul>}
      <div className="mt-2 flex flex-wrap items-center gap-3">
        <Actions r={r} countries={recommended.map((m) => m.country)} objective={objective} onUse={onUse} />
        <Button size="sm" variant="ghost" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Hide report' : 'Detailed report'}</Button>
      </div>
      {open && <Report r={r} objective={objective} onUse={onUse} />}
    </li>
  );
}

/**
 * Recommendations made automatically from Ivyhuts intake dates and inventory, with where the students of each
 * destination come from. Nothing is created until a person chooses it.
 */
export function RecommendationsPanel({ objective, onUse, className }: ActionProps & { className?: string }) {
  const { can } = useWorkspace();
  const q = useRecommendations();
  const [all, setAll] = useState(false);
  if (!can(PERMISSIONS.INTELLIGENCE_READ) || !q.data) return null;
  const data = q.data;
  const items = all ? data.items : data.items.slice(0, objective ? 2 : 3);
  return (
    <Panel title="Recommended now" description="From Ivyhuts intake dates and available listings, and where each destination’s international students come from." className={className}>
      {!data.items.length ? (
        <p className="text-sm text-muted">{data.reason ?? 'Nothing to recommend yet.'}{!data.connected && can(PERMISSIONS.SETTINGS_SERVICES_MANAGE) && <> <Link href="/workspace/service-settings" className="font-medium text-primary hover:underline">Open integration settings</Link></>}</p>
      ) : (
        <>
          <ul className="space-y-2">{items.map((r) => <Item key={r.destination} r={r} objective={objective} onUse={onUse} />)}</ul>
          {data.items.length > items.length && <button type="button" className="mt-2 text-xs font-medium text-primary hover:underline" onClick={() => setAll(true)}>Show {data.items.length - items.length} more destinations</button>}
          <ul className="mt-2 list-disc space-y-0.5 pl-4 text-xs text-muted">{data.caveats.map((c) => <li key={c}>{c}</li>)}</ul>
        </>
      )}
    </Panel>
  );
}
