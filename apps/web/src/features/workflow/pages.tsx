'use client';

import Link from 'next/link';
import { ArrowLeft, ArrowRight, Sparkles } from 'lucide-react';
import { useWorkspace } from '@/lib/session';
import { findModule } from '@/lib/navigation';
import { PageContainer, PageHeader } from '@/components/layout/page';
import { ButtonLink } from '@/components/ui/button';
import { Alert, Skeleton } from '@/components/ui/primitives';
import { ErrorState } from '@/components/ui/states';
import { STAGES, STAGE_BY_ID, type StageDef, type StageId } from '@/lib/workflow';
import { StageMap } from './stage-map';
import { StagePanels } from './stage-panels';
import { StatePill, ToolLinkCard } from './ui';
import { useWorkflow } from './use-workflow';

/** Tools of a stage the current member may open, resolved from the single route catalogue. */
export function useStageTools(stage: StageDef) {
  const { can } = useWorkspace();
  return stage.tools
    .map((href) => findModule(href))
    .filter((m): m is NonNullable<typeof m> => Boolean(m) && (!m!.permission || can(m!.permission)));
}

function ToolGrid({ stage }: { stage: StageDef }) {
  const tools = useStageTools(stage);
  if (tools.length === 0) return null;
  return (
    <section aria-labelledby="tools-title">
      <h2 id="tools-title" className="mb-2 text-base font-semibold tracking-tight">Detailed tools in this stage</h2>
      <p className="mb-3 text-sm text-muted">The full tools are unchanged. Use them when you need to go deeper than the summary above.</p>
      <div className="grid gap-2.5 sm:grid-cols-2 xl:grid-cols-3">
        {tools.map((t) => (
          <ToolLinkCard key={t.href} href={t.href} title={t.title} description={t.description} icon={t.icon} />
        ))}
      </div>
    </section>
  );
}

export function WorkflowPage() {
  const { derived, isError, error, refetch } = useWorkflow();
  return (
    <PageContainer className="max-w-350 space-y-6">
      <PageHeader title="Marketing workflow" description="One connected process: understand the business, discover the market, analyse, strategise, plan, create, approve, execute, measure and learn. Open any stage at any time." actions={<ButtonLink href="/approvals" size="sm" variant="secondary">Approvals</ButtonLink>} />
      {isError && !derived ? <ErrorState error={error} onRetry={() => void refetch()} /> : <StageMap stages={derived?.stages} current={derived?.next.stage ?? null} />}
      <p className="text-sm text-muted">
        Every object keeps its origin. A recommendation links back to the analysis or strategy it came from, a brief to its strategy, and measured results flow back into the Marketing Brain for the next cycle.
      </p>
    </PageContainer>
  );
}

/** A good first question for each stage. It only pre-fills the assistant; nothing is sent until the person sends it. */
const ASK: Record<StageId, string> = {
  understand: 'What do you know about my business, and what important information is missing?',
  discover: 'What have you found about my market, audience and competitors, and what stands out?',
  analyse: 'What changed in my marketing results recently, and what should I look into first?',
  strategise: 'Summarise my current strategy, what it prioritises, and what evidence it rests on.',
  plan: 'Based on my approved strategy, what should I plan next and why?',
  create: 'What content would best support my current strategy, and why?',
  review: 'What is waiting for my approval, and which items matter most?',
  execute: 'What is ready to execute, and what needs attention before it can go ahead?',
  measure: 'How are my results tracking against my goals, and what have we learned so far?',
};

export function StagePage({ id }: { id: StageId }) {
  const stage = STAGE_BY_ID[id];
  const index = STAGES.findIndex((s) => s.id === id);
  const prev = STAGES[index - 1] ?? STAGES[STAGES.length - 1]!;
  const next = STAGES[index + 1] ?? STAGES[0]!;
  const { data: d, derived, isError, error, refetch } = useWorkflow();
  const status = derived?.stages[id];

  return (
    <PageContainer className="max-w-350 space-y-6">
      <PageHeader
        title={`${index + 1}. ${stage.title}`}
        description={stage.purpose}
        badge={status ? <StatePill state={status.state} /> : undefined}
        actions={
          <>
            <ButtonLink href={`/assistant?ask=${encodeURIComponent(ASK[id])}`} size="sm" variant="secondary"><Sparkles className="size-4" aria-hidden />Ask about this stage</ButtonLink>
          </>
        }
      />
      {status && <p className="-mt-3 text-sm text-muted" aria-live="polite">{status.headline}</p>}
      {derived && derived.next.stage === id && (
        <Alert tone="info" title="Recommended next step">
          <span className="flex flex-wrap items-center justify-between gap-3">
            <span>{derived.next.title}: {derived.next.why}</span>
            <Link href={derived.next.href} className="inline-flex items-center gap-1 font-medium text-primary hover:underline">{derived.next.label}<ArrowRight className="size-3.5" aria-hidden /></Link>
          </span>
        </Alert>
      )}
      {isError && !d ? (
        <ErrorState error={error} onRetry={() => void refetch()} />
      ) : !d ? (
        <div className="space-y-3" role="status" aria-label="Loading this stage">
          <Skeleton className="h-28 rounded-xl" />
          <Skeleton className="h-64 rounded-xl" />
        </div>
      ) : (
        <StagePanels stage={id} d={d} />
      )}
      <ToolGrid stage={stage} />
      <nav aria-label="Neighbouring stages" className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4 text-sm">
        <Link href={`/workflow/${prev.id}`} className="inline-flex items-center gap-1.5 text-muted hover:text-foreground">
          <ArrowLeft className="size-4" aria-hidden />
          {index === 0 ? 'Learn: ' : 'Previous: '}
          {prev.title}
        </Link>
        <Link href="/workflow" className="text-muted hover:text-foreground">All stages</Link>
        <Link href={`/workflow/${next.id}`} className="inline-flex items-center gap-1.5 font-medium text-primary hover:underline">
          {index === STAGES.length - 1 ? 'Next cycle: ' : 'Next: '}
          {next.title}
          <ArrowRight className="size-4" aria-hidden />
        </Link>
      </nav>
    </PageContainer>
  );
}

/** Every tool, by the stage it serves. The escape hatch for advanced users; nothing is hidden or removed. */
export function ToolsPage() {
  const { can } = useWorkspace();
  const seen = new Set<string>();
  const workspace = ['/workspace/team', '/workspace/organizations', '/workspace/settings', '/workspace/service-settings', '/workspace/activity', '/command-center', '/intelligence/activity', '/intelligence/chat'].map((h) => findModule(h)).filter((m): m is NonNullable<typeof m> => Boolean(m) && (!m!.permission || can(m!.permission)));
  return (
    <PageContainer className="max-w-350 space-y-8">
      <PageHeader title="All tools" description="The detailed tools behind each workflow stage. Most work happens in the workflow itself; come here for the full tool when you need it." />
      {STAGES.map((stage) => {
        const tools = stage.tools.map((h) => findModule(h)).filter((m): m is NonNullable<typeof m> => Boolean(m) && (!m!.permission || can(m!.permission))).filter((m) => (seen.has(m.href) ? false : (seen.add(m.href), true)));
        if (tools.length === 0) return null;
        return (
          <section key={stage.id} aria-labelledby={`tools-${stage.id}`}>
            <div className="mb-2 flex items-center justify-between gap-3">
              <h2 id={`tools-${stage.id}`} className="flex items-center gap-2 text-base font-semibold tracking-tight">
                <stage.icon className="size-4 text-muted" aria-hidden />
                {stage.title}
              </h2>
              <Link href={`/workflow/${stage.id}`} className="text-sm font-medium text-primary hover:underline">Open stage</Link>
            </div>
            <div className="grid gap-2.5 sm:grid-cols-2 xl:grid-cols-3">
              {tools.map((t) => (
                <ToolLinkCard key={t.href} href={t.href} title={t.title} description={t.description} icon={t.icon} />
              ))}
            </div>
          </section>
        );
      })}
      <section aria-labelledby="tools-workspace">
        <h2 id="tools-workspace" className="mb-2 text-base font-semibold tracking-tight">Workspace &amp; system</h2>
        <div className="grid gap-2.5 sm:grid-cols-2 xl:grid-cols-3">
          {workspace.map((t) => (
            <ToolLinkCard key={t.href} href={t.href} title={t.title} description={t.description} icon={t.icon} />
          ))}
        </div>
      </section>
    </PageContainer>
  );
}

/** Business & Brand: the context every stage reuses, in one place. */
export function BusinessPage() {
  const understand = STAGE_BY_ID.understand;
  const tools = useStageTools(understand).filter((t) => t.href !== '/workspace/business');
  const { derived } = useWorkflow();
  const status = derived?.stages.understand;
  return (
    <PageContainer className="max-w-350 space-y-6">
      <PageHeader title="Business & Brand" description="What the platform knows about the business. It is entered once and reused by research, analysis, strategy and content." badge={status ? <StatePill state={status.state} /> : undefined} />
      {status && <p className="-mt-3 text-sm text-muted">{status.headline}</p>}
      <div className="grid gap-2.5 sm:grid-cols-2 xl:grid-cols-3">
        {tools.map((t) => (
          <ToolLinkCard key={t.href} href={t.href} title={t.title} description={t.description} icon={t.icon} />
        ))}
      </div>
      <p className="text-sm text-muted">
        See the full picture, including what is missing and what needs confirmation, in <Link href="/workflow/understand" className="text-primary hover:underline">Stage 1: Understand</Link>.
      </p>
    </PageContainer>
  );
}
