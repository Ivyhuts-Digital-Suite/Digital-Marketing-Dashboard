'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Bot, FlaskConical, LoaderCircle, Lock } from 'lucide-react';
import type { ReactNode } from 'react';
import { AI_PROVIDER_LABELS, CLAIM_KINDS, DOCUMENT_STATUS_LABELS, FACT_ORIGIN_LABELS, FINDING_CLASS_LABELS, FINDING_CLASSES, RECOMMENDATION_STATUS_LABELS, type ClaimKind, type ConfidenceLevel, type DocumentStatus, type FactOrigin, type FindingClass, type Permission, type RecommendationPriority, type RecommendationStatus, type VerificationState } from '@mp/shared';
import type { AiTaskDto, GenerationMetaDto } from '@mp/types';
import { cn } from '@/lib/cn';
import { useWorkspace } from '@/lib/session';
import { PageContainer, PageHeader } from '@/components/layout/page';
import { Button } from '@/components/ui/button';
import { Alert, Badge, Card, type BadgeTone } from '@/components/ui/primitives';
import { EmptyState } from '@/components/ui/states';
import { dateTimeShort, errorMessage } from '@/features/crm/presentation';
import { useAiMutation, useAiStatus, useTask } from './api';

export const AI_TABS: Array<{ href: string; label: string; permission: Permission }> = [
  { href: '/intelligence/brain', label: 'Marketing Brain', permission: 'ai:read' },
  { href: '/intelligence/research', label: 'Research', permission: 'ai:read' },
  { href: '/intelligence/strategy', label: 'Strategy', permission: 'ai:read' },
  { href: '/intelligence/analytics', label: 'Analytics Intelligence', permission: 'ai:read' },
  { href: '/intelligence/recommendations', label: 'Recommendations', permission: 'ai:read' },
  { href: '/intelligence/activity', label: 'AI activity', permission: 'ai:usage_read' },
];

export function AiTabs() {
  const pathname = usePathname();
  const { can } = useWorkspace();
  return (
    <nav aria-label="AI Intelligence sections" className="mb-5 flex gap-1 overflow-x-auto border-b border-border">
      {AI_TABS.filter((t) => can(t.permission)).map((t) => {
        const active = pathname.startsWith(t.href);
        return (
          <Link key={t.href} href={t.href} aria-current={active ? 'page' : undefined} className={cn('-mb-px whitespace-nowrap border-b-2 px-3 py-2 text-sm font-medium transition-colors', active ? 'border-primary text-foreground' : 'border-transparent text-muted hover:text-foreground')}>
            {t.label}
          </Link>
        );
      })}
    </nav>
  );
}

export function AiNoAccess({ title }: { title: string }) {
  return (
    <PageContainer>
      <PageHeader title={title} />
      <Card>
        <EmptyState icon={Lock} title="You don't have access to AI Intelligence here" description="Ask an administrator for a role that includes it." />
      </Card>
    </PageContainer>
  );
}

/**
 * Honest provider state: an explicit empty state when no AI provider is configured, and a
 * banner when the deterministic test provider is active (its output is not real AI).
 */
export function ProviderNotice({ agent }: { agent?: 'research' | 'strategy' | 'analytics' | 'brain' }) {
  const status = useAiStatus();
  if (!status.data) return null;
  const a = agent ? status.data.agents.find((x) => x.id === agent) : null;
  if (status.data.testMode) {
    return (
      <Alert tone="warning" className="mb-4" title="Test provider active — results are not real AI output">
        The server is running with the deterministic test provider (development or review only). Generated text is placeholder content.
      </Alert>
    );
  }
  if (a && !a.available) {
    return (
      <Card className="mb-4">
        <EmptyState icon={Bot} title={a.enabled ? 'No AI provider is configured' : `${a.name} is disabled`} description={a.reason ?? 'Configure an AI provider on the server to use this feature.'} />
      </Card>
    );
  }
  return null;
}

export function useAgentAvailable(agent: 'research' | 'strategy' | 'analytics' | 'brain') {
  const status = useAiStatus();
  return status.data?.agents.find((a) => a.id === agent)?.available ?? false;
}

/** Live progress of a background AI task, with cancel. */
export function TaskProgress({ taskId, onDone, label }: { taskId: string | null; onDone?: (task: AiTaskDto) => ReactNode; label: string }) {
  const task = useTask(taskId);
  const cancel = useAiMutation((id: string) => ({ path: `/ai/tasks/${id}/cancel`, method: 'POST' }));
  if (!taskId || !task.data) return null;
  const t = task.data;
  if (t.status === 'SUCCEEDED') return <>{onDone?.(t) ?? <Alert tone="success">{label} finished.</Alert>}</>;
  if (t.status === 'FAILED') return <Alert tone="danger" title={`${label} failed`}>{t.error?.message ?? 'The AI task failed.'}</Alert>;
  if (t.status === 'CANCELLED') return <Alert tone="info">{label} was cancelled.</Alert>;
  return (
    <div className="rounded-lg border border-border bg-surface p-3" role="status" aria-live="polite">
      <div className="flex items-center justify-between gap-3">
        <span className="flex items-center gap-2 text-sm">
          <LoaderCircle className="size-4 animate-spin text-primary" aria-hidden />
          {label}: {t.status === 'QUEUED' ? 'queued' : (t.progress.message ?? t.progress.stage)}
        </span>
        <Button size="sm" variant="ghost" loading={cancel.isPending} onClick={() => cancel.mutate(t.id)}>
          Cancel
        </Button>
      </div>
      <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-surface-muted" aria-hidden>
        <div className="h-full rounded-full bg-primary transition-all" style={{ width: `${Math.max(5, t.progress.percent)}%` }} />
      </div>
      {cancel.isError && <p className="mt-1 text-xs text-danger">{errorMessage(cancel.error)}</p>}
    </div>
  );
}

const ORIGIN_TONES: Record<FactOrigin, BadgeTone> = { USER: 'success', IMPORTED: 'primary', DERIVED: 'primary', AI_HYPOTHESIS: 'warning', RESEARCH: 'neutral' };
export function OriginBadge({ origin }: { origin: FactOrigin }) {
  return <Badge tone={ORIGIN_TONES[origin]}>{FACT_ORIGIN_LABELS[origin]}</Badge>;
}
export function VerificationBadge({ state }: { state: VerificationState }) {
  return <Badge tone={state === 'VERIFIED' ? 'success' : state === 'REJECTED' ? 'danger' : 'warning'}>{state === 'VERIFIED' ? 'Verified' : state === 'REJECTED' ? 'Rejected' : 'Unverified'}</Badge>;
}
const STATUS_TONES: Record<DocumentStatus, BadgeTone> = { DRAFT: 'neutral', PENDING_REVIEW: 'warning', ACCEPTED: 'success', REJECTED: 'danger', ARCHIVED: 'neutral' };
export function StatusBadge({ status, labels }: { status: DocumentStatus; labels?: Partial<Record<DocumentStatus, string>> }) {
  return <Badge tone={STATUS_TONES[status]}>{labels?.[status] ?? DOCUMENT_STATUS_LABELS[status]}</Badge>;
}
const REC_STATUS_TONES: Record<RecommendationStatus, BadgeTone> = { DRAFT: 'primary', PENDING_REVIEW: 'warning', ACCEPTED: 'success', IN_PROGRESS: 'primary', COMPLETED: 'success', REJECTED: 'danger', EXPIRED: 'neutral', ARCHIVED: 'neutral' };
export function RecommendationStatusBadge({ status }: { status: RecommendationStatus }) {
  return <Badge tone={REC_STATUS_TONES[status]}>{RECOMMENDATION_STATUS_LABELS[status]}</Badge>;
}
const PRIORITY_TONES: Record<RecommendationPriority, BadgeTone> = { CRITICAL: 'danger', HIGH: 'warning', MEDIUM: 'primary', LOW: 'neutral' };
export function PriorityBadge({ priority }: { priority: RecommendationPriority }) {
  return <Badge tone={PRIORITY_TONES[priority]}>{priority.charAt(0) + priority.slice(1).toLowerCase()}</Badge>;
}
const FINDING_TONES: Record<FindingClass, BadgeTone> = { YOUR_DATA: 'primary', SOURCED: 'success', INTERPRETATION: 'neutral', HYPOTHESIS: 'warning' };
/** How a finding is supported: your own data, a retrieved source, an interpretation, or an unverified hypothesis. */
export function FindingClassBadge({ value }: { value: string }) {
  const key = (FINDING_CLASSES as readonly string[]).includes(value) ? (value as FindingClass) : 'INTERPRETATION';
  return <Badge tone={FINDING_TONES[key]}>{FINDING_CLASS_LABELS[key]}</Badge>;
}
export function ConfidenceBadge({ level }: { level: ConfidenceLevel }) {
  return <Badge tone={level === 'HIGH' ? 'success' : level === 'MEDIUM' ? 'primary' : 'neutral'}>{level.charAt(0) + level.slice(1).toLowerCase()} confidence</Badge>;
}
export const CLAIM_LABELS: Record<ClaimKind, string> = { SOURCED: 'Sourced', INTERNAL_DATA: 'Your data', INTERPRETATION: 'Interpretation', HYPOTHESIS: 'Hypothesis' };
const CLAIM_TONES: Record<ClaimKind, BadgeTone> = { SOURCED: 'success', INTERNAL_DATA: 'primary', INTERPRETATION: 'neutral', HYPOTHESIS: 'warning' };
export function ClaimBadge({ kind }: { kind: ClaimKind }) {
  return <Badge tone={CLAIM_TONES[kind]}>{CLAIM_LABELS[kind]}</Badge>;
}
export const CLAIM_ORDER = CLAIM_KINDS;

/** Who generated a document and how: provider, model, time; test output is labeled. */
export function GenerationMeta({ meta }: { meta: GenerationMetaDto }) {
  return (
    <span className="mt-1 flex flex-wrap items-center gap-x-2 text-xs text-muted">
      {meta.provider === 'test' ? (
        <span className="inline-flex items-center gap-1 text-warning">
          <FlaskConical className="size-3" aria-hidden /> Test provider (not real AI)
        </span>
      ) : meta.provider === 'none' ? (
        <span>Computed from your data (no AI call)</span>
      ) : (
        <span>
          {AI_PROVIDER_LABELS[meta.provider as keyof typeof AI_PROVIDER_LABELS] ?? meta.provider} · {meta.model}
        </span>
      )}
      {meta.fallbackFrom && <span className="text-warning">(fallback from {meta.fallbackFrom})</span>}
      <span>· {dateTimeShort(meta.generatedAt)}</span>
      {meta.contextVersion ? <span>· context v{meta.contextVersion}</span> : null}
    </span>
  );
}

export function SectionList({ title, items, empty = 'None stated.' }: { title: string; items: string[]; empty?: string }) {
  return (
    <div>
      <h3 className="text-sm font-semibold">{title}</h3>
      {items.length ? (
        <ul className="mt-1 list-disc space-y-0.5 pl-5 text-sm">
          {items.map((i, n) => (
            <li key={n}>{i}</li>
          ))}
        </ul>
      ) : (
        <p className="mt-1 text-sm text-muted">{empty}</p>
      )}
    </div>
  );
}
