'use client';

import { useState } from 'react';
import { useWorkspace } from '@/lib/session';
import { Skeleton } from '@/components/ui/primitives';
import { ErrorState } from '@/components/ui/states';
import { ProblemsAndOpportunities, RecommendedActions } from './actions';
import { DataCoverage } from './coverage';
import { useAnalyse, useEnsureOnOpen } from './hooks';
import { HealthOverview } from './health';
import { AiIntelligence, CompetitorInsights } from './intelligence';
import { Section, TextLink } from './parts';
import { PerformanceAnalysis } from './performance';
import { StatusBar } from './status';

/**
 * The Analyse stage: what is happening, why, what works, what does not, and what to do next.
 * The numbers load immediately from stored data; data refresh and AI analysis are requested in
 * the background once on entry, only if something is stale or new.
 */
export function AnalyseWorkspace() {
  const { can } = useWorkspace();
  const [days, setDays] = useState(30);
  const { data: o, isError, error, refetch } = useAnalyse(days);
  const canAct = can('campaigns:read') || can('ai:use');
  useEnsureOnOpen(days, Boolean(o) && canAct);

  if (isError && !o) return <ErrorState error={error} onRetry={() => void refetch()} />;
  if (!o) {
    return (
      <div className="space-y-3" role="status" aria-label="Loading the analysis">
        <Skeleton className="h-28 rounded-xl" />
        <Skeleton className="h-64 rounded-xl" />
      </div>
    );
  }

  return (
    <div className="space-y-8">
      <StatusBar o={o} days={days} onDays={setDays} canAct={canAct} />

      <Section id="health" step={1} title="Marketing health" question="What is happening? Key results for the period, compared with the one before.">
        <HealthOverview o={o} />
      </Section>

      <Section id="performance" step={2} title="Performance" question="Which channels and campaigns are working, and where does the money go?">
        <PerformanceAnalysis o={o} />
      </Section>

      <Section id="intelligence" step={3} title="AI marketing intelligence" question="Why is it happening? What is working and what is not?">
        <AiIntelligence o={o} />
      </Section>

      <Section id="competitors" step={4} title="Competitor and market insights" question="What are competitors saying, and where could you stand out?" action={<TextLink href="/workflow/discover">Discover</TextLink>}>
        <CompetitorInsights o={o} />
      </Section>

      <Section id="findings" step={5} title="Problems and opportunities" question="What needs attention first?">
        <ProblemsAndOpportunities o={o} />
      </Section>

      <Section id="actions" step={6} title="Recommended actions" question="What should the business do next?">
        <RecommendedActions o={o} days={days} />
      </Section>

      <Section id="coverage" step={7} title="Data coverage and reliability" question="How far can these results be trusted?">
        <DataCoverage items={o.coverage} days={days} canAct={canAct} />
        <details className="text-xs text-muted">
          <summary className="cursor-pointer text-subtle hover:text-foreground">How these numbers are calculated</summary>
          <ul className="mt-1 list-disc space-y-0.5 pl-4">
            {o.limitations.map((l) => (
              <li key={l}>{l}</li>
            ))}
          </ul>
        </details>
      </Section>
    </div>
  );
}
