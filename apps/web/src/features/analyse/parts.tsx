'use client';

import Link from 'next/link';
import type { ReactNode } from 'react';
import type { AnalyseMetricDto, FindingLayer } from '@mp/types';
import { MetricCard as SharedMetricCard, type MetricChange } from '@/components/ui/metric-card';
import { Badge } from '@/components/ui/primitives';
import { formatCount, formatMoney, formatPercent } from '@/features/analytics/format';
import { describeChange, describeMetric } from '@/features/analytics/plain-language';

/** A value in the unit the metric declares. Null is never rendered as zero. */
export function formatValue(m: Pick<AnalyseMetricDto, 'unit' | 'currency'>, v: number | null, compact = false): string {
  if (v === null) return 'Not available';
  if (m.unit === 'money') return formatMoney(v, m.currency ?? 'USD', { compact });
  if (m.unit === 'percent') return formatPercent(v, 1);
  if (m.unit === 'ratio') return `${v.toFixed(2)}×`;
  return formatCount(v, { compact });
}

export function formatDateTime(iso: string | null) {
  return iso ? new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso)) : null;
}

export function agoText(iso: string | null, now = Date.now()) {
  if (!iso) return 'never';
  const mins = Math.floor((now - new Date(iso).getTime()) / 60_000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 48) return `${hours} h ago`;
  return `${Math.floor(hours / 24)} days ago`;
}

/** The comparison as the shared metric tile expects it: text, direction, and whether it is good for the business. */
function changeOf(m: AnalyseMetricDto): MetricChange | null {
  if (m.value === null || m.changePct === null) return null;
  const up = m.changePct > 0;
  const flat = m.changePct === 0;
  const good = m.better === 'NEUTRAL' || flat ? null : (m.better === 'UP') === up;
  return { text: `${up ? '+' : ''}${m.changePct}%`, direction: flat ? 'flat' : up ? 'up' : 'down', assessment: good === null ? 'neutral' : good ? 'improved' : 'worsened' };
}

/**
 * One headline number on the shared metric tile: value, change against the previous equal period,
 * a daily trend where the data has one, and the plain-language meaning on demand.
 */
export function MetricCard({ m, trend }: { m: AnalyseMetricDto; trend?: Array<number | null> }) {
  const plain = describeMetric(m.key.startsWith('wonRevenue') ? 'wonRevenue' : m.key, m.value, m.currency);
  const change = describeChange(m.changePct, m.better);
  const noPrevious = m.value !== null && m.changePct === null;
  return (
    <SharedMetricCard
      label={m.label}
      value={m.value === null ? null : formatValue(m, m.value, true)}
      {...(m.unavailable && { unavailable: m.unavailable })}
      change={changeOf(m)}
      hint={noPrevious ? 'No previous period' : undefined}
      {...(trend && { trend, trendTone: 'primary' as const })}
      info={
        <span className="block space-y-1">
          {plain && <span className="block">{plain}</span>}
          {change && <span className="block">{change}</span>}
          <span className="block text-subtle">{m.explain}</span>
          <span className="block text-subtle">Source: {m.source}</span>
        </span>
      }
    />
  );
}

const LAYER: Record<FindingLayer | 'VERIFIED', { label: string; tone: 'success' | 'neutral' | 'warning' }> = {
  VERIFIED: { label: 'Verified data', tone: 'success' },
  OBSERVED: { label: 'Observed', tone: 'success' },
  INTERPRETATION: { label: 'AI interpretation', tone: 'neutral' },
  HYPOTHESIS: { label: 'Hypothesis', tone: 'warning' },
};
export function LayerBadge({ layer }: { layer: FindingLayer | 'VERIFIED' }) {
  return <Badge tone={LAYER[layer].tone}>{LAYER[layer].label}</Badge>;
}

export const PRIORITY_TONE = { CRITICAL: 'danger', HIGH: 'warning', MEDIUM: 'primary', LOW: 'neutral' } as const;
export const CONFIDENCE_LABEL = { HIGH: 'High confidence', MEDIUM: 'Medium confidence', LOW: 'Low confidence' } as const;

/** A section with a number, a question it answers, and a stable anchor. */
export function Section({ id, step, title, question, action, children }: { id: string; step: number; title: string; question?: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section id={id} aria-labelledby={`${id}-title`} className="scroll-mt-20 space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2 id={`${id}-title`} className="text-lg font-semibold tracking-tight">
            <span className="mr-2 text-muted tabular-nums">{step}.</span>
            {title}
          </h2>
          {question && <p className="text-sm text-muted">{question}</p>}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

export function TextLink({ href, children }: { href: string; children: ReactNode }) {
  const external = /^https?:/.test(href);
  return external ? (
    <a href={href} target="_blank" rel="noopener noreferrer nofollow" className="text-primary hover:underline">
      {children}
    </a>
  ) : (
    <Link href={href} className="text-primary hover:underline">
      {children}
    </Link>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="rounded-xl border border-dashed border-border px-4 py-6 text-center text-sm text-muted">{children}</p>;
}
