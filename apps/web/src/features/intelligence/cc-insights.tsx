'use client';

import Link from 'next/link';
import { useMemo, useState } from 'react';
import { AlertTriangle, ArrowRight, CircleAlert, Info, Radar, Sparkles, TrendingDown, TrendingUp } from 'lucide-react';
import type { CommandCenterDto, InsightExplanationDto } from '@mp/types';
import { Button } from '@/components/ui/button';
import { Drawer } from '@/components/ui/drawer';
import { LevelMeter } from '@/components/ui/level-meter';
import { Badge, type BadgeTone } from '@/components/ui/primitives';
import { Section, SectionNote } from '@/components/ui/section';
import { Segmented } from '@/components/ui/tabs';
import { cn } from '@/lib/cn';
import { Explanation } from './why';

type Importance = 'critical' | 'warning' | 'positive' | 'info';

interface Insight {
  id: string;
  title: string;
  category: string;
  importance: Importance;
  confidence: 'HIGH' | 'MEDIUM' | 'LOW' | null;
  /** Why it matters: one or two sentences. */
  summary: string;
  explanation: InsightExplanationDto | null;
  /** Plain bullet points for insights that have no full explanation (e.g. competitor changes). */
  points: string[];
  evidenceCount: number;
  keyEvidence: string | null;
  action: { label: string; href: string };
}

const IMPORTANCE = {
  critical: { label: 'Critical', tone: 'danger' as BadgeTone, icon: CircleAlert, text: 'text-danger', rank: 0 },
  warning: { label: 'Important', tone: 'warning' as BadgeTone, icon: AlertTriangle, text: 'text-warning', rank: 1 },
  positive: { label: 'Positive', tone: 'success' as BadgeTone, icon: Sparkles, text: 'text-success', rank: 2 },
  info: { label: 'Worth knowing', tone: 'primary' as BadgeTone, icon: Info, text: 'text-primary', rank: 3 },
};

const keyEvidence = (e: InsightExplanationDto | null) => (e?.evidence[0] ? `${e.evidence[0].label}: ${e.evidence[0].value}` : null);
const firstAction = (e: InsightExplanationDto | null, fallback: string) => (e?.dashboardHelp[0] ? { label: e.dashboardHelp[0].label, href: e.dashboardHelp[0].href } : { label: 'Open', href: fallback });

/** Collects what the system found, from real Command Center data only. Duplicates (same title) are merged. */
export function buildInsights(d: CommandCenterDto): Insight[] {
  const out: Insight[] = [];
  const seen = new Set<string>();
  const add = (i: Insight) => {
    const key = i.title.trim().toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(i);
  };

  for (const a of d.attention)
    add({ id: `att-${a.id}`, title: a.title, category: 'Needs attention', importance: a.severity, confidence: null, summary: a.explanation.whyItMatters || a.explanation.what, explanation: a.explanation, points: [], evidenceCount: a.explanation.evidence.length, keyEvidence: keyEvidence(a.explanation), action: firstAction(a.explanation, a.href) });

  if (d.campaigns.available && d.campaigns.intelligence.available)
    for (const f of d.campaigns.intelligence.findings)
      add({ id: `find-${f.id}`, title: f.title, category: 'Campaigns', importance: f.severity, confidence: null, summary: f.explanation.whyItMatters || f.explanation.what, explanation: f.explanation, points: [], evidenceCount: f.explanation.evidence.length, keyEvidence: keyEvidence(f.explanation), action: firstAction(f.explanation, f.campaign?.id ? `/campaigns/${f.campaign.id}` : '/marketing-analytics') });

  if (d.trends.available)
    for (const t of d.trends.items)
      add({ id: `trend-${t.id}`, title: t.title, category: 'Market trend', importance: t.direction === 'DECLINING' ? 'warning' : 'info', confidence: t.confidence, summary: t.explanation.relevance || t.explanation.whyItMatters || t.description, explanation: t.explanation, points: [], evidenceCount: t.evidence.length, keyEvidence: `${t.direction.charAt(0) + t.direction.slice(1).toLowerCase()} · ${t.observations.at(-1)?.sources ?? t.evidence.length} sources`, action: { label: 'See trend', href: '/intelligence/trends' } });

  if (d.competitors.available)
    for (const c of d.competitors.recent.filter((r) => r.changes.length))
      add({ id: `comp-${c.id}-${c.capturedAt}`, title: `${c.name}: ${c.changes[0]}`, category: 'Competitor', importance: 'info', confidence: null, summary: c.summary, explanation: null, points: c.changes, evidenceCount: c.changes.length, keyEvidence: c.kind === 'AD_LIBRARY' ? 'Meta Ad Library' : 'Public web scan', action: { label: 'Review competitor', href: `/intelligence/competitors/${c.id}` } });

  return out.sort((a, b) => IMPORTANCE[a.importance].rank - IMPORTANCE[b.importance].rank);
}

function InsightCard({ i, onOpen }: { i: Insight; onOpen: () => void }) {
  const m = IMPORTANCE[i.importance];
  const Icon = i.category === 'Market trend' ? (i.importance === 'warning' ? TrendingDown : TrendingUp) : i.category === 'Competitor' ? Radar : m.icon;
  return (
    <li className="flex flex-col rounded-xl border border-border bg-surface p-4 shadow-xs">
      <div className="flex items-start gap-3">
        <span className={cn('mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg bg-surface-muted', m.text)}>
          <Icon className="size-4" aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge tone={m.tone}>{m.label}</Badge>
            <span className="text-xs text-muted">{i.category}</span>
          </div>
          <h3 className="mt-1 text-sm font-semibold leading-snug text-foreground">
            <button type="button" onClick={onOpen} aria-haspopup="dialog" className="text-left hover:text-primary hover:underline">
              {i.title}
            </button>
          </h3>
        </div>
      </div>
      <p className="mt-2 line-clamp-2 text-sm text-muted">{i.summary}</p>
      <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1.5">
        {i.confidence && <LevelMeter level={i.confidence} label="Confidence" />}
        {i.keyEvidence && <span className="max-w-full truncate rounded-md bg-surface-muted px-2 py-0.5 text-xs text-muted">{i.keyEvidence}</span>}
        {i.evidenceCount > 0 && <span className="text-xs text-subtle">{i.evidenceCount} evidence point{i.evidenceCount === 1 ? '' : 's'}</span>}
      </div>
      <div className="mt-auto flex items-center justify-between gap-2 pt-3">
        <button type="button" onClick={onOpen} aria-haspopup="dialog" className="text-xs font-medium text-primary hover:underline">
          Full analysis
        </button>
        <Link href={i.action.href} className="inline-flex items-center gap-1 text-xs font-medium text-foreground hover:text-primary">
          {i.action.label}
          <ArrowRight className="size-3" aria-hidden />
        </Link>
      </div>
    </li>
  );
}

/** "What the system found": compact cards that open into the complete analysis and evidence. */
export function InsightsSection({ d }: { d: CommandCenterDto }) {
  const insights = useMemo(() => buildInsights(d), [d]);
  const [filter, setFilter] = useState('all');
  const [showAll, setShowAll] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const categories = [...new Set(insights.map((i) => i.category))];
  const filtered = insights.filter((i) => filter === 'all' || i.category === filter);
  const visible = showAll ? filtered : filtered.slice(0, 6);
  const open = insights.find((i) => i.id === openId) ?? null;

  return (
    <Section
      id="insights"
      title="AI marketing insights"
      description="Found automatically from your campaigns, market and competitors. Open one for the full analysis and its evidence."
      action={categories.length > 1 ? <Segmented label="Insight category" value={filter} onChange={(v) => { setFilter(v); setShowAll(false); }} options={[{ value: 'all', label: 'All', count: insights.length }, ...categories.map((c) => ({ value: c, label: c }))]} /> : undefined}
    >
      {!insights.length ? (
        <SectionNote>No notable findings in this period. Insights appear when campaign data, a trend scan or a competitor scan shows something worth acting on.</SectionNote>
      ) : (
        <>
          <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {visible.map((i) => (
              <InsightCard key={i.id} i={i} onOpen={() => setOpenId(i.id)} />
            ))}
          </ul>
          {filtered.length > 6 && (
            <div className="mt-3 text-center">
              <Button variant="ghost" size="sm" onClick={() => setShowAll((v) => !v)}>
                {showAll ? 'Show fewer' : `Show all ${filtered.length}`}
              </Button>
            </div>
          )}
        </>
      )}
      <Drawer open={Boolean(open)} onClose={() => setOpenId(null)} title={open?.title ?? ''} description={open ? `${open.category} · ${IMPORTANCE[open.importance].label}` : undefined}>
        {open &&
          (open.explanation ? (
            <Explanation e={open.explanation} />
          ) : (
            <div className="space-y-3 text-sm">
              <p className="text-foreground">{open.summary}</p>
              <ul className="list-disc space-y-1 pl-4 text-muted">
                {open.points.map((p) => (
                  <li key={p}>{p}</li>
                ))}
              </ul>
              <Link href={open.action.href} className="inline-flex items-center gap-1 font-medium text-primary hover:underline">
                {open.action.label} <ArrowRight className="size-3.5" aria-hidden />
              </Link>
            </div>
          ))}
      </Drawer>
    </Section>
  );
}
