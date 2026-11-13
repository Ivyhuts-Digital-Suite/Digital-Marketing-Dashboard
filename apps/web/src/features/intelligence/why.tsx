'use client';

import Link from 'next/link';
import { useState } from 'react';
import { ExternalLink, HelpCircle } from 'lucide-react';
import { EVIDENCE_TYPE_LABELS } from '@mp/shared';
import type { InsightExplanationDto } from '@mp/types';
import { Dialog } from '@/components/ui/dialog';
import { Badge } from '@/components/ui/primitives';
import { cn } from '@/lib/cn';

const SOURCE_LABELS: Record<string, string> = { CAMPAIGN_DATA: 'Ad platform data', CRM: 'Your CRM', BRAIN: 'Marketing Brain', WEB: 'Public web source', AD_LIBRARY: 'Meta Ad Library', AI: 'AI analysis', MEMBER: 'Team input' };

/** Plain-language explanation body: what, why, why it matters, evidence, next steps, help, limits. */
export function Explanation({ e }: { e: InsightExplanationDto }) {
  return (
    <div className="space-y-4 text-sm">
      <Block title="What happened">{e.what}</Block>
      {e.why && <Block title="Why it may have happened">{e.why}</Block>}
      {e.whyItMatters && <Block title="Why it matters">{e.whyItMatters}</Block>}
      {e.evidence.length > 0 && (
        <div>
          <h3 className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-muted">Evidence</h3>
          <ul className="divide-y divide-border rounded-lg border border-border">
            {e.evidence.map((x, i) => (
              <li key={i} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                <span className="min-w-0">
                  <span className="block text-foreground">
                    {x.url ? (
                      <a href={x.url} target="_blank" rel="noopener noreferrer nofollow" className="inline-flex items-center gap-1 text-primary hover:underline">
                        {x.label} <ExternalLink className="size-3" aria-hidden />
                      </a>
                    ) : (
                      x.label
                    )}
                  </span>
                  <span className="text-xs text-muted">
                    {SOURCE_LABELS[x.sourceKind] ?? x.sourceKind}
                    {x.period ? ` · ${x.period.from} – ${x.period.to}` : ''}
                    {x.asOf ? ` · retrieved ${x.asOf.slice(0, 10)}` : ''}
                  </span>
                </span>
                <span className="flex items-center gap-2">
                  <span className="font-medium tabular-nums">{x.value}</span>
                  <Badge tone={x.evidence === 'AI_HYPOTHESIS' || x.evidence === 'ESTIMATE' ? 'warning' : 'neutral'}>{EVIDENCE_TYPE_LABELS[x.evidence]}</Badge>
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {e.nextSteps.length > 0 && (
        <div>
          <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted">What to do next</h3>
          <ul className="list-disc space-y-0.5 pl-4">
            {e.nextSteps.map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ul>
        </div>
      )}
      {e.dashboardHelp.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {e.dashboardHelp.map((h) => (
            <Link key={h.href + h.label} href={h.href} className="rounded-lg border border-border px-3 py-1.5 text-xs font-medium text-primary hover:bg-surface-hover">
              {h.label}
            </Link>
          ))}
        </div>
      )}
      {e.limitations.length > 0 && (
        <div className="rounded-lg bg-surface-muted p-3">
          <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted">Limitations and uncertainty</h3>
          <ul className="list-disc space-y-0.5 pl-4 text-xs text-muted">
            {e.limitations.map((l) => (
              <li key={l}>{l}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function Block({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div>
      <h3 className="mb-0.5 text-xs font-semibold uppercase tracking-wide text-muted">{title}</h3>
      <p className="text-foreground">{children}</p>
    </div>
  );
}

/** Reusable "Why am I seeing this?" trigger + dialog. */
export function WhyButton({ title, explanation, className }: { title: string; explanation: InsightExplanationDto; className?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className={cn('inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline', className)}>
        <HelpCircle className="size-3.5" aria-hidden /> Why am I seeing this?
      </button>
      <Dialog open={open} onClose={() => setOpen(false)} title={title} size="lg">
        <Explanation e={explanation} />
      </Dialog>
    </>
  );
}
