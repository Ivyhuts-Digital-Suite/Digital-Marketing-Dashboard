'use client';

import Link from 'next/link';
import { ChevronLeft, ChevronRight, ExternalLink, Info, TrendingDown, TrendingUp } from 'lucide-react';
import { useRef, type ReactNode } from 'react';
import type { AnalyseAiFindingDto, AnalyseOverviewDto } from '@mp/types';
import { Disclosure } from '@/components/ui/disclosure';
import { Alert, Badge } from '@/components/ui/primitives';
import { Muted, Panel } from '@/features/workflow/ui';
import { agoText, CONFIDENCE_LABEL, Empty, LayerBadge, TextLink } from './parts';

const GROUPS = [
  { key: 'WORKING', title: 'What is working', hint: 'Keep doing and learn from these', icon: TrendingUp, tone: 'success', band: 'border-t-success', chip: 'bg-success-soft text-success' },
  { key: 'NOT_WORKING', title: 'What is not working', hint: 'Look at these first', icon: TrendingDown, tone: 'warning', band: 'border-t-warning', chip: 'bg-warning-soft text-warning' },
  { key: 'CONTEXT', title: 'Other changes and context', hint: 'Worth knowing, not urgent', icon: Info, tone: 'neutral', band: 'border-t-border-strong', chip: 'bg-surface-muted text-muted' },
] as const;

/** One finding as a compact tile: the headline, what the data shows, the AI's reading, and the next step. Proof is one click away. */
function FindingTile({ f, accent }: { f: AnalyseAiFindingDto; accent: string }) {
  return (
    <li className={`pg-rise flex w-[19rem] shrink-0 snap-start flex-col gap-2 rounded-2xl border border-t-4 border-border bg-surface p-4 shadow-card sm:w-80 ${accent}`}>
      <h4 className="text-sm font-semibold leading-snug text-foreground">{f.title}</h4>
      <p className="text-sm"><LayerBadge layer="VERIFIED" /> <span className="ml-1 text-muted">{f.observation}</span></p>
      {f.interpretation && (
        <p className="line-clamp-4 text-sm"><LayerBadge layer="INTERPRETATION" /> <span className="ml-1 text-muted">{f.interpretation}</span></p>
      )}
      <p className="mt-auto flex items-start gap-1.5 pt-1 text-sm text-foreground">
        <span aria-hidden className="mt-0.5 text-primary">→</span>
        <span>{f.nextStep}</span>
      </p>
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-2">
        <Badge>{CONFIDENCE_LABEL[f.confidence]}</Badge>
        {(f.hypotheses.length > 0 || f.metrics.length > 0 || f.evidence.length > 0) && (
          <Disclosure summary="Evidence" className="text-right">
            <div className="space-y-2 text-left text-xs text-muted">
              {f.hypotheses.length > 0 && (
                <div className="flex gap-1.5">
                  <LayerBadge layer="HYPOTHESIS" />
                  <ul className="list-disc space-y-0.5 pl-4">
                    {f.hypotheses.map((h) => (
                      <li key={h}>{h}</li>
                    ))}
                  </ul>
                </div>
              )}
              <ul className="space-y-0.5">
                {f.metrics.map((m) => (
                  <li key={m.name}>
                    {m.name}: <span className="tabular-nums text-foreground">{m.current ?? 'n/a'}</span>
                    {m.previous ? ` (previous ${m.previous})` : ''}
                    {m.change !== null ? ` · ${m.change > 0 ? '+' : ''}${m.change}%` : ''}
                  </li>
                ))}
                {f.evidence.map((e) => (
                  <li key={`${e.type}-${e.label}`}>Source: {e.label}</li>
                ))}
              </ul>
            </div>
          </Disclosure>
        )}
      </div>
    </li>
  );
}

/**
 * A horizontal rail: tiles sit side by side and scroll sideways with snap, arrow buttons or the
 * keyboard (the rail is focusable). It scrolls by roughly one tile so nothing is skipped.
 */
function Rail({ label, children }: { label: string; children: ReactNode }) {
  const ref = useRef<HTMLUListElement>(null);
  const by = (dir: 1 | -1) => ref.current?.scrollBy({ left: dir * 336, behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  return (
    <div className="relative">
      <ul ref={ref} tabIndex={0} aria-label={label} className="-mx-1 flex snap-x snap-mandatory gap-3 overflow-x-auto px-1 pb-3 pt-1 [scrollbar-width:thin] focus-visible:outline-2 focus-visible:outline-ring">
        {children}
      </ul>
      <div className="mt-1 hidden justify-end gap-1.5 sm:flex">
        <button type="button" onClick={() => by(-1)} aria-label={`Scroll ${label} left`} className="rounded-lg border border-border p-1.5 text-muted transition-colors hover:bg-surface-hover hover:text-foreground">
          <ChevronLeft className="size-4" aria-hidden />
        </button>
        <button type="button" onClick={() => by(1)} aria-label={`Scroll ${label} right`} className="rounded-lg border border-border p-1.5 text-muted transition-colors hover:bg-surface-hover hover:text-foreground">
          <ChevronRight className="size-4" aria-hidden />
        </button>
      </div>
    </div>
  );
}

/** The central intelligence component: the AI's reading of the numbers, with each statement labelled by how it is supported. */
export function AiIntelligence({ o }: { o: AnalyseOverviewDto }) {
  const r = o.intelligence;
  if (!r) {
    return (
      <Empty>
        {o.state.lifecycle === 'ANALYZING' ? 'The AI is reading your results now. This section fills in when it finishes.' : 'No AI analysis has been written yet. The numbers above are already available. Use “Run analysis” to add explanations, hypotheses and recommendations.'}
        {!o.state.canRun && o.state.runBlockedReason && o.state.lifecycle !== 'ANALYZING' && <span className="mt-1 block text-xs text-subtle">{o.state.runBlockedReason}</span>}
      </Empty>
    );
  }
  return (
    <div className="space-y-4">
      {r.stale && <Alert tone="info">Newer data has arrived since this analysis was written. Use “Re-run analysis” to update it.</Alert>}
      <Panel title="Summary" description={`Written ${agoText(r.createdAt)} for ${r.range.from} to ${r.range.to}${r.provider !== 'none' ? ` · ${r.provider}` : ''}`}>
        <p className="text-sm">{r.summary}</p>
        <p className="mt-2 flex flex-wrap items-center gap-1.5 text-xs text-muted">
          <LayerBadge layer="VERIFIED" /> computed from your data <LayerBadge layer="INTERPRETATION" /> the AI’s explanation <LayerBadge layer="HYPOTHESIS" /> a possible cause to check, not a proven one
        </p>
      </Panel>
      {r.findings.length === 0 ? (
        <Muted>No notable findings were identified for this period.</Muted>
      ) : (
        <div className="space-y-5">
          {GROUPS.map((g) => {
            const list = r.findings.filter((f) => f.group === g.key);
            if (!list.length) return null;
            const rail = (
              <Rail label={g.title}>
                {list.map((f) => (
                  <FindingTile key={f.index} f={f} accent={g.band} />
                ))}
              </Rail>
            );
            return g.key === 'CONTEXT' ? (
              <section key={g.key} aria-label={g.title}>
                <Disclosure summary={`${g.title} (${list.length})`} className="mb-2">
                  {rail}
                </Disclosure>
              </section>
            ) : (
              <section key={g.key} aria-label={g.title} className="space-y-2">
                <div className="flex items-center gap-2.5">
                  <span className={`flex size-8 items-center justify-center rounded-xl ${g.chip}`}>
                    <g.icon className="size-4" aria-hidden />
                  </span>
                  <div>
                    <h3 className="flex items-center gap-2 text-sm font-semibold">
                      {g.title} <Badge tone={g.tone}>{list.length}</Badge>
                    </h3>
                    <p className="text-xs text-muted">{g.hint}</p>
                  </div>
                </div>
                {rail}
              </section>
            );
          })}
        </div>
      )}
      {r.dataQuality.length > 0 && (
        <details className="text-xs text-muted">
          <summary className="cursor-pointer text-subtle hover:text-foreground">Data limits the AI was told about</summary>
          <ul className="mt-1 list-disc space-y-0.5 pl-4">
            {r.dataQuality.map((d) => (
              <li key={d}>{d}</li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

/** Competitor and market insights, reusing the Discover module’s analysis and its ad evidence. */
export function CompetitorInsights({ o }: { o: AnalyseOverviewDto }) {
  const c = o.competitors;
  if (!c.available || !c.analysis) {
    return (
      <Empty>
        {c.reason ?? 'Competitor ads are collected but not analysed yet.'}{' '}
        <Link href="/workflow/discover" className="font-medium text-primary hover:underline">Open Discover</Link>
      </Empty>
    );
  }
  const a = c.analysis;
  const observed = a.findings.filter((f) => f.layer === 'OBSERVED' || f.layer === 'INTERPRETATION').slice(0, 5);
  const gaps = a.findings.filter((f) => f.theme === 'OPPORTUNITY').slice(0, 3);
  return (
    <div className="space-y-4">
      <Panel title="What competitors are saying" description={`${c.totalAds} ads from ${c.confirmed} confirmed competitor${c.confirmed === 1 ? '' : 's'} · ${c.activeAds} running · analysed ${agoText(a.generatedAt)}`} action={<TextLink href="/workflow/discover">Open competitor workspace</TextLink>}>
        <p className="text-sm">{a.summary}</p>
        {a.stale && <p className="mt-2 text-xs text-warning">New competitor ads were collected after this analysis. Re-run it in Discover.</p>}
        {observed.length > 0 && (
          <ul className="mt-3 space-y-2">
            {observed.map((f) => (
              <li key={f.id} className="rounded-lg border border-border bg-surface-muted px-3 py-2 text-sm">
                <span className="mr-2"><LayerBadge layer={f.layer === 'OBSERVED' ? 'OBSERVED' : 'INTERPRETATION'} /></span>
                {f.text}
                {f.evidence.length > 0 && (
                  <details className="mt-1 text-xs text-muted">
                    <summary className="cursor-pointer text-subtle hover:text-foreground">{f.evidence.length} ad{f.evidence.length === 1 ? '' : 's'} behind this</summary>
                    <ul className="mt-1 space-y-0.5">
                      {f.evidence.map((e) => (
                        <li key={e.id}>
                          <span className="font-medium text-foreground">{e.competitorName}</span>: “{e.excerpt}”{' '}
                          <a href={e.libraryUrl} target="_blank" rel="noopener noreferrer nofollow" className="inline-flex items-center gap-0.5 text-primary hover:underline">view in Meta Ad Library <ExternalLink className="size-3" aria-hidden /></a>
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
              </li>
            ))}
          </ul>
        )}
      </Panel>
      <div className="grid gap-4 lg:grid-cols-2">
        <Panel title="Possible gaps to differentiate in" description="Hypotheses to test against your own results">
          {gaps.length === 0 && c.hypotheses.length === 0 ? (
            <Muted>No gaps were identified from the collected ads.</Muted>
          ) : (
            <ul className="space-y-2 text-sm">
              {gaps.map((g) => (
                <li key={g.id}><LayerBadge layer="HYPOTHESIS" /> <span className="ml-1">{g.text}</span></li>
              ))}
              {c.hypotheses.map((h) => (
                <li key={h}><LayerBadge layer="HYPOTHESIS" /> <span className="ml-1">{h}</span></li>
              ))}
            </ul>
          )}
        </Panel>
        <Panel title="What cannot be known" description="Meta publishes only some competitor ads">
          <p className="text-sm text-muted">A competitor’s ad being active does not show that it works. These are not available, and nothing here estimates them:</p>
          <p className="mt-2 flex flex-wrap gap-1.5">
            {c.unavailableMetrics.map((m) => (
              <Badge key={m}>{m}</Badge>
            ))}
          </p>
          {a.limitations.length > 0 && (
            <ul className="mt-2 list-disc space-y-0.5 pl-4 text-xs text-muted">
              {a.limitations.slice(0, 3).map((l) => (
                <li key={l}>{l}</li>
              ))}
            </ul>
          )}
        </Panel>
      </div>
    </div>
  );
}
