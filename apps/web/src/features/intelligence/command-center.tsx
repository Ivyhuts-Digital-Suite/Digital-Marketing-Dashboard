'use client';

import Link from 'next/link';
import type { ReactNode } from 'react';
import { AlertTriangle, ArrowRight, CircleAlert, Info, Sparkles } from 'lucide-react';
import { CONTENT_PLATFORM_LABELS, CONTENT_STATUS_LABELS, INTELLIGENCE_EVENT_LABELS, VIDEO_PROJECT_STATUS_LABELS, type ContentPlatform, type ContentStatus, type VideoProjectStatus } from '@mp/shared';
import type { CommandCenterDto } from '@mp/types';
import { useWorkspace } from '@/lib/session';
import { cn } from '@/lib/cn';
import { PageContainer, PageHeader } from '@/components/layout/page';
import { ButtonLink } from '@/components/ui/button';
import { Badge, Skeleton } from '@/components/ui/primitives';
import { ErrorState } from '@/components/ui/states';
import { useApi } from './api';
import { WhyButton } from './why';

const money = (micros: number, currency: string) => `${new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 }).format(micros / 1_000_000)} ${currency}`;
const day = (iso: string) => new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(new Date(iso.length === 10 ? `${iso}T12:00:00` : iso));

function Panel({ id, title, href, action, children, unavailable }: { id: string; title: string; href?: string; action?: ReactNode; children?: ReactNode; unavailable?: string | null }) {
  return (
    <section id={id} aria-labelledby={`${id}-title`} className="rounded-xl border border-border bg-surface shadow-xs">
      <div className="flex items-center justify-between gap-2 border-b border-border px-4 py-3">
        <h2 id={`${id}-title`} className="text-sm font-semibold text-foreground">{title}</h2>
        {action ?? (href && <Link href={href} className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline">Open <ArrowRight className="size-3" aria-hidden /></Link>)}
      </div>
      <div className="p-4">{unavailable ? <p className="text-sm text-muted">{unavailable}</p> : children}</div>
    </section>
  );
}

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-lg border border-border p-3">
      <p className="text-xs text-muted">{label}</p>
      <p className="mt-0.5 text-xl font-semibold tabular-nums text-foreground">{value}</p>
      {hint && <p className="text-xs text-subtle">{hint}</p>}
    </div>
  );
}

const SEVERITY = { critical: { icon: CircleAlert, tone: 'text-danger', badge: 'danger' as const, label: 'Critical' }, warning: { icon: AlertTriangle, tone: 'text-warning', badge: 'warning' as const, label: 'Warning' }, info: { icon: Info, tone: 'text-primary', badge: 'primary' as const, label: 'Info' }, positive: { icon: Sparkles, tone: 'text-success', badge: 'success' as const, label: 'Positive' } };

export function CommandCenterPage() {
  const { organization } = useWorkspace();
  const cc = useApi<CommandCenterDto>('/intelligence/command-center', { permission: null });
  const d = cc.data;
  return (
    <PageContainer>
      <PageHeader title="Command Center" description={`What is happening in ${organization.name}'s marketing, why, and what to do next. Every insight links to its evidence.`} actions={<ButtonLink href="/intelligence/chat" variant="secondary">Ask the Marketing Chat</ButtonLink>} />
      {cc.isError ? (
        <ErrorState error={cc.error} onRetry={() => void cc.refetch()} />
      ) : !d ? (
        <div className="grid gap-4 md:grid-cols-2">{[0, 1, 2, 3].map((k) => <Skeleton key={k} className="h-48" />)}</div>
      ) : (
        <div className="space-y-5">
          <Panel id="attention" title="Needs your attention">
            {d.attention.length ? (
              <ul className="divide-y divide-border">
                {d.attention.map((a) => {
                  const s = SEVERITY[a.severity];
                  return (
                    <li key={a.id} className="flex flex-wrap items-start justify-between gap-3 py-3">
                      <span className="flex min-w-0 gap-2">
                        <s.icon className={cn('mt-0.5 size-4 shrink-0', s.tone)} aria-hidden />
                        <span className="min-w-0">
                          <Link href={a.href} className="block font-medium text-foreground hover:text-primary hover:underline">{a.title}</Link>
                          <span className="block text-sm text-muted">{a.explanation.what}</span>
                          <WhyButton title={a.title} explanation={a.explanation} className="mt-1" />
                        </span>
                      </span>
                      <Badge tone={s.badge}>{s.label}</Badge>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="text-sm text-muted">Nothing needs your attention right now.</p>
            )}
          </Panel>

          <div className="grid gap-5 lg:grid-cols-2">
            <Panel id="business" title="Business overview" href="/intelligence/brain" unavailable={!d.business.available ? d.business.reason : null}>
              {d.business.available && (
                <div className="space-y-3 text-sm">
                  <p className="text-foreground">{d.business.description ?? 'Add a business description in the Marketing Brain.'}</p>
                  <div className="grid grid-cols-2 gap-3">
                    <Stat label="Products in the Brain" value={String(d.business.products)} />
                    <Stat label="Profile completeness" value={`${d.business.profileCompleteness.filled}/${d.business.profileCompleteness.total}`} />
                  </div>
                  {d.business.objectives.length > 0 && <p className="text-muted">Objectives: {d.business.objectives.join(' · ')}</p>}
                </div>
              )}
            </Panel>

            <Panel id="measurement" title="Measurement" href="/reports" unavailable={!d.measurement.available ? d.measurement.reason : null}>
              {d.measurement.available && (
                <div className="space-y-3 text-sm">
                  <div className="grid grid-cols-3 gap-3">
                    <Stat label="CRM leads (30 days)" value={d.measurement.crm.leads === null ? '—' : String(d.measurement.crm.leads)} hint={d.measurement.crm.scope === 'OWN' ? 'your records' : undefined} />
                    <Stat label="Qualified" value={d.measurement.crm.qualified === null ? '—' : String(d.measurement.crm.qualified)} />
                    <Stat label="Won deals" value={d.measurement.crm.wonDeals === null ? '—' : String(d.measurement.crm.wonDeals)} />
                  </div>
                  <p className="text-muted">Published content (recorded): {d.measurement.published.count} total, {d.measurement.published.last30Days} in 30 days.</p>
                  <p className="text-xs text-subtle">{d.measurement.contentPerformance.reason}</p>
                  <p className="text-xs text-subtle">{d.measurement.strategyEffectiveness}</p>
                </div>
              )}
            </Panel>
          </div>

          <Panel id="campaigns" title="Campaign intelligence (last 30 days vs the 30 before)" href="/marketing-analytics" unavailable={!d.campaigns.available ? d.campaigns.reason : !d.campaigns.intelligence.available ? d.campaigns.intelligence.reason : null}>
            {d.campaigns.available && d.campaigns.intelligence.available && (
              <div className="space-y-4">
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  {d.campaigns.intelligence.summary.flatMap((s) => [
                    <Stat key={`${s.currency}-spend`} label={`Spend (${s.currency})`} value={money(s.spendMicros, s.currency)} hint={s.previousSpendMicros !== null ? `before: ${money(s.previousSpendMicros, s.currency)}` : undefined} />,
                    <Stat key={`${s.currency}-plat`} label="Platform-reported leads" value={s.platformLeads === null ? '—' : String(s.platformLeads)} hint="from Google / Meta" />,
                    <Stat key={`${s.currency}-crm`} label="CRM leads" value={s.crmLeads === null ? '—' : String(s.crmLeads)} hint="from your CRM" />,
                    <Stat key={`${s.currency}-q`} label="Qualified leads" value={s.qualified === null ? '—' : String(s.qualified)} />,
                  ])}
                </div>
                <ul className="divide-y divide-border">
                  {d.campaigns.intelligence.findings.slice(0, 6).map((f) => (
                    <li key={f.id} className="py-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-medium text-foreground">{f.title}</span>
                        <Badge tone={SEVERITY[f.severity].badge}>{SEVERITY[f.severity].label}</Badge>
                      </div>
                      <p className="mt-0.5 text-sm text-muted">{f.explanation.what}</p>
                      <WhyButton title={f.title} explanation={f.explanation} className="mt-1" />
                    </li>
                  ))}
                  {!d.campaigns.intelligence.findings.length && <li className="py-3 text-sm text-muted">No notable changes in this period.</li>}
                </ul>
              </div>
            )}
          </Panel>

          <div className="grid gap-5 lg:grid-cols-2">
            <Panel id="competitors" title="Competitor activity" href="/intelligence/competitors" unavailable={!d.competitors.available ? d.competitors.reason : null}>
              {d.competitors.available && (
                <div className="space-y-2 text-sm">
                  <p className="text-muted" data-testid="cc-workbook">{d.competitors.workbook ? `Workbook v${d.competitors.workbook.version}: ${d.competitors.workbook.records} observations from ${d.competitors.workbook.brands} brands.` : 'No Brands to Ads workbook imported yet.'} <Link href="/intelligence/market-workbook" className="text-primary hover:underline">Open</Link></p>
                  <p className="text-muted">{d.competitors.tracked} tracked competitor(s).{!d.competitors.scansAvailable && d.competitors.scanReason ? ` ${d.competitors.scanReason}` : ''}</p>
                  {d.competitors.recent.length ? (
                    <ul className="divide-y divide-border">
                      {d.competitors.recent.map((r, i) => (
                        <li key={i} className="py-2">
                          <Link href={`/intelligence/competitors/${r.id}`} className="font-medium text-foreground hover:text-primary hover:underline">{r.name}</Link>
                          <span className="text-xs text-muted"> · {r.kind === 'AD_LIBRARY' ? 'Ad Library' : 'Web scan'} · {day(r.capturedAt)}</span>
                          <p className="text-muted">{r.summary}</p>
                          {r.changes[0] && <p className="text-xs text-subtle">{r.changes[0]}</p>}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="text-muted">No competitor intelligence collected yet.</p>
                  )}
                </div>
              )}
            </Panel>

            <Panel id="trends" title="Market trends" href="/intelligence/trends" unavailable={!d.trends.available ? d.trends.reason : null}>
              {d.trends.available &&
                (d.trends.items.length ? (
                  <ul className="divide-y divide-border">
                    {d.trends.items.map((t) => (
                      <li key={t.id} className="py-2 text-sm">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-medium text-foreground">{t.title}</span>
                          <Badge tone={t.direction === 'DECLINING' ? 'warning' : 'primary'}>{t.direction.toLowerCase()}</Badge>
                        </div>
                        <p className="text-muted">{t.explanation.whyItMatters || t.description}</p>
                        <WhyButton title={t.title} explanation={t.explanation} className="mt-1" />
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-sm text-muted">No trends with enough dated evidence yet.</p>
                ))}
            </Panel>
          </div>

          <Panel id="strategy" title="Strategy and recommendations" href="/intelligence/strategy" unavailable={!d.strategy.available ? d.strategy.reason : null}>
            {d.strategy.available && (
              <div className="grid gap-4 md:grid-cols-2">
                <div className="space-y-2 text-sm">
                  {d.strategy.active ? (
                    <>
                      <Link href={`/intelligence/strategy/${d.strategy.active.id}`} className="font-medium text-foreground hover:text-primary hover:underline">{d.strategy.active.title}</Link>
                      {d.strategy.active.outdated && <Badge tone="warning" className="ml-2">May be outdated</Badge>}
                      <p className="text-muted">{d.strategy.active.summary}</p>
                      {d.strategy.active.pillars.length > 0 && <p className="text-xs text-subtle">Content pillars: {d.strategy.active.pillars.join(' · ')}</p>}
                    </>
                  ) : (
                    <p className="text-muted">No accepted strategy yet.</p>
                  )}
                </div>
                <div className="text-sm">
                  <p className="text-muted">{d.strategy.recommendations.pendingReview} waiting for review · {d.strategy.recommendations.accepted} accepted</p>
                  <ul className="mt-2 space-y-1">
                    {d.strategy.recommendations.top.map((r) => (
                      <li key={r.id} className="flex items-center justify-between gap-2">
                        <Link href="/intelligence/recommendations" className="truncate text-foreground hover:text-primary hover:underline">{r.title}</Link>
                        <Badge>{r.priority.toLowerCase()}</Badge>
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            )}
          </Panel>

          <Panel id="content" title="Content production" href="/content-studio" unavailable={!d.content.available ? d.content.reason : null}>
            {d.content.available && (
              <div className="space-y-4 text-sm">
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
                  {(['DRAFT', 'PENDING_REVIEW', 'APPROVED', 'SCHEDULED', 'PUBLISHED'] as ContentStatus[]).map((s) => <Stat key={s} label={CONTENT_STATUS_LABELS[s]} value={String(d.content.available ? (d.content.byStatus[s] ?? 0) : 0)} />)}
                  <Stat label="Briefs" value={`${d.content.briefs.draft + d.content.briefs.ready}`} hint={d.content.briefs.outdated ? `${d.content.briefs.outdated} may be outdated` : `${d.content.briefs.ready} ready`} />
                </div>
                <div className="grid gap-4 md:grid-cols-3">
                  <div>
                    <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted">Review queue</h3>
                    {d.content.pendingReview.length ? d.content.pendingReview.map((i) => <Link key={i.id} href={`/content-studio/${i.id}`} className="block truncate hover:text-primary hover:underline">{i.title} <span className="text-xs text-muted">({CONTENT_PLATFORM_LABELS[i.platform as ContentPlatform] ?? i.platform})</span></Link>) : <p className="text-muted">Empty.</p>}
                  </div>
                  <div>
                    <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted">Upcoming</h3>
                    {d.content.upcoming.length ? d.content.upcoming.map((e) => <p key={e.id} className="truncate">{day(e.date)} · {e.title}</p>) : <p className="text-muted">Nothing scheduled.</p>}
                  </div>
                  <div>
                    <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted">Videos</h3>
                    {d.content.videos.recent.length ? d.content.videos.recent.map((v) => <Link key={v.id} href={`/content-studio/video/${v.id}`} className="block truncate hover:text-primary hover:underline">{v.title} <span className="text-xs text-muted">({VIDEO_PROJECT_STATUS_LABELS[v.status as VideoProjectStatus]})</span></Link>) : <p className="text-muted">No video projects.</p>}
                  </div>
                </div>
                <p className="text-xs text-muted">Images: {d.content.images.generated} generated, {d.content.images.awaitingApproval} awaiting approval.</p>
              </div>
            )}
          </Panel>

          {d.recentChanges.length > 0 && (
            <Panel id="changes" title="Recent changes in your intelligence">
              <ul className="space-y-1 text-sm">
                {d.recentChanges.map((e) => (
                  <li key={e.id} className="flex flex-wrap justify-between gap-2">
                    <span>{e.summary} <span className="text-xs text-muted">({INTELLIGENCE_EVENT_LABELS[e.type]})</span></span>
                    <span className="text-xs text-muted">{day(e.createdAt)}{e.affected.strategies + e.affected.briefs > 0 ? ` · flagged ${e.affected.strategies} strategy(ies), ${e.affected.briefs} brief(s)` : ''}</span>
                  </li>
                ))}
              </ul>
            </Panel>
          )}
        </div>
      )}
    </PageContainer>
  );
}
