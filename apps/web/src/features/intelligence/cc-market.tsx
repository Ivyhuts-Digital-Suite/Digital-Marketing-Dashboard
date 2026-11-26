'use client';

import Link from 'next/link';
import { useState } from 'react';
import { ArrowRight, FileSpreadsheet, TrendingDown, TrendingUp, Minus, Sparkles } from 'lucide-react';
import type { CommandCenterDto, MarketTrendDto } from '@mp/types';
import { Drawer } from '@/components/ui/drawer';
import { LevelMeter } from '@/components/ui/level-meter';
import { Badge } from '@/components/ui/primitives';
import { Section, SectionNote } from '@/components/ui/section';
import { Sparkline } from '@/components/ui/sparkline';
import { cn } from '@/lib/cn';
import { Explanation } from './why';

const day = (iso: string) => new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(new Date(iso.length === 10 ? `${iso}T12:00:00` : iso));

const DIRECTION = {
  EMERGING: { label: 'Emerging', icon: Sparkles, tone: 'text-primary', spark: 'primary' as const },
  RISING: { label: 'Rising', icon: TrendingUp, tone: 'text-success', spark: 'success' as const },
  STEADY: { label: 'Steady', icon: Minus, tone: 'text-muted', spark: 'muted' as const },
  DECLINING: { label: 'Declining', icon: TrendingDown, tone: 'text-danger', spark: 'danger' as const },
};

function TrendCard({ t, onOpen }: { t: MarketTrendDto; onOpen: () => void }) {
  const dir = DIRECTION[t.direction];
  const sources = t.observations.map((o) => o.sources);
  const latest = t.observations.at(-1);
  return (
    <li className="rounded-xl border border-border bg-surface p-4 shadow-xs">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className={cn('flex items-center gap-1 text-xs font-semibold', dir.tone)}>
            <dir.icon className="size-3.5" aria-hidden />
            {dir.label}
          </p>
          <h3 className="mt-0.5 text-sm font-semibold leading-snug text-foreground">
            <button type="button" onClick={onOpen} aria-haspopup="dialog" className="text-left hover:text-primary hover:underline">
              {t.title}
            </button>
          </h3>
        </div>
        {sources.length > 1 && (
          <div className="w-20 shrink-0" title="Sources per observation over time">
            <Sparkline values={sources} tone={dir.spark} />
          </div>
        )}
      </div>
      <p className="mt-1.5 line-clamp-2 text-sm text-muted">{t.explanation.relevance || t.explanation.whyItMatters || t.description}</p>
      {t.explanation.opportunity && (
        <p className="mt-1.5 line-clamp-2 text-sm text-foreground">
          <span className="font-medium text-primary">Opportunity: </span>
          {t.explanation.opportunity}
        </p>
      )}
      <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1">
        <LevelMeter level={t.confidence} label="Evidence" />
        <span className="text-xs text-subtle">
          {latest ? `${latest.sources} source${latest.sources === 1 ? '' : 's'} · ` : ''}seen since {day(t.firstSeenAt)}
        </span>
      </div>
    </li>
  );
}

/** Competitor movements and market trends, each opening into its sources. */
export function MarketSection({ d }: { d: CommandCenterDto }) {
  const [openTrend, setOpenTrend] = useState<MarketTrendDto | null>(null);
  const competitors = d.competitors;
  const trends = d.trends;
  return (
    <Section id="market" title="Market and competitor intelligence" description="What changed around you: competitor activity, emerging trends, and the opportunity or threat each one suggests.">
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-foreground">Competitor activity</h3>
            <Link href="/intelligence/competitors" className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline">
              All competitors <ArrowRight className="size-3" aria-hidden />
            </Link>
          </div>
          {!competitors.available ? (
            <SectionNote>{competitors.reason}</SectionNote>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
                <Badge>{competitors.tracked} tracked</Badge>
                {competitors.workbook ? (
                  <Link href="/intelligence/market-workbook" data-testid="cc-workbook" className="inline-flex items-center gap-1 rounded-full border border-border px-2 py-0.5 hover:bg-surface-hover">
                    <FileSpreadsheet className="size-3" aria-hidden />
                    Workbook v{competitors.workbook.version}: {competitors.workbook.records} observations, {competitors.workbook.brands} brands
                  </Link>
                ) : (
                  <Link href="/intelligence/market-workbook" data-testid="cc-workbook" className="text-primary hover:underline">
                    Import the Brands to Ads workbook
                  </Link>
                )}
              </div>
              {!competitors.scansAvailable && competitors.scanReason && <p className="text-xs text-muted">{competitors.scanReason}</p>}
              {competitors.recent.length ? (
                <ul className="space-y-3">
                  {competitors.recent.slice(0, 4).map((r) => (
                    <li key={`${r.id}-${r.capturedAt}`} className="rounded-xl border border-border bg-surface p-4 shadow-xs">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <Link href={`/intelligence/competitors/${r.id}`} className="text-sm font-semibold text-foreground hover:text-primary hover:underline">
                          {r.name}
                        </Link>
                        <span className="text-xs text-muted">
                          {r.kind === 'AD_LIBRARY' ? 'Meta Ad Library' : 'Web scan'} · {day(r.capturedAt)}
                        </span>
                      </div>
                      <p className="mt-1 line-clamp-2 text-sm text-muted">{r.summary}</p>
                      {r.changes.length > 0 && (
                        <ul className="mt-2 space-y-1">
                          {r.changes.slice(0, 2).map((c) => (
                            <li key={c} className="flex gap-1.5 text-xs text-foreground">
                              <span aria-hidden className="mt-1.5 size-1 shrink-0 rounded-full bg-primary" />
                              {c}
                            </li>
                          ))}
                        </ul>
                      )}
                    </li>
                  ))}
                </ul>
              ) : (
                <SectionNote action={<Link href="/intelligence/competitors" className="text-sm font-medium text-primary hover:underline">Add competitors</Link>}>No competitor intelligence has been collected yet.</SectionNote>
              )}
            </>
          )}
        </div>

        <div className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-foreground">Market trends</h3>
            <Link href="/intelligence/trends" className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline">
              All trends <ArrowRight className="size-3" aria-hidden />
            </Link>
          </div>
          {!trends.available ? (
            <SectionNote>{trends.reason}</SectionNote>
          ) : trends.items.length ? (
            <ul className="space-y-3">
              {trends.items.slice(0, 4).map((t) => (
                <TrendCard key={t.id} t={t} onOpen={() => setOpenTrend(t)} />
              ))}
            </ul>
          ) : (
            <SectionNote>No trends with enough dated evidence yet.</SectionNote>
          )}
        </div>
      </div>
      <Drawer open={Boolean(openTrend)} onClose={() => setOpenTrend(null)} title={openTrend?.title ?? ''} description={openTrend ? `${DIRECTION[openTrend.direction].label} trend` : undefined}>
        {openTrend && (
          <div className="space-y-4">
            <Explanation e={openTrend.explanation} />
            {openTrend.explanation.contentIdeas.length > 0 && (
              <div>
                <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted">Content ideas</h3>
                <ul className="list-disc space-y-0.5 pl-4 text-sm">
                  {openTrend.explanation.contentIdeas.map((c) => (
                    <li key={c}>{c}</li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}
      </Drawer>
    </Section>
  );
}
