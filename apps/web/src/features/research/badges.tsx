import { BadgeCheck, Bot, CircleHelp, Gauge, Lightbulb, Quote } from 'lucide-react';
import { FRESHNESS_LABELS, SESSION_FINDING_KIND_LABELS, SOURCE_TYPE_LABELS, type Confidence, type FreshnessState, type SessionFindingKind, type SourceType } from '@mp/shared';
import { Badge, type BadgeTone } from '@/components/ui/primitives';
import { cn } from '@/lib/cn';

const FRESH_TONE: Record<FreshnessState, BadgeTone> = { FRESH: 'success', AGING: 'warning', STALE: 'danger', REFRESH_REQUESTED: 'primary', REFRESHING: 'primary', REFRESH_FAILED: 'danger', NEVER: 'neutral' };

/** Freshness in words (colour is never the only signal) and, where known, the age behind it. */
export function FreshnessBadge({ state, ageHours, className }: { state: FreshnessState; ageHours?: number | null; className?: string }) {
  const age = ageHours === null || ageHours === undefined ? null : ageHours < 1 ? `${Math.max(1, Math.round(ageHours * 60))} min old` : ageHours < 48 ? `${Math.round(ageHours)} h old` : `${Math.round(ageHours / 24)} days old`;
  return (
    <Badge tone={FRESH_TONE[state]} className={className}>
      <Gauge className="size-3" aria-hidden />
      {FRESHNESS_LABELS[state]}
      {age && state !== 'NEVER' && <span className="font-normal opacity-80">· {age}</span>}
    </Badge>
  );
}

/** What a statement is: each kind has its own icon, label and meaning, so a recommendation can never pass as a fact. */
export const KIND_LOOK: Record<SessionFindingKind, { icon: typeof BadgeCheck; tone: BadgeTone; meaning: string }> = {
  VERIFIED_FACT: { icon: BadgeCheck, tone: 'success', meaning: 'A person confirmed this against a cited source.' },
  PROVIDER_METRIC: { icon: Gauge, tone: 'primary', meaning: 'A number reported by a provider. Not independently verified.' },
  OBSERVATION: { icon: Quote, tone: 'neutral', meaning: 'What a source or record says, attributed to it.' },
  INFERENCE: { icon: CircleHelp, tone: 'warning', meaning: 'A conclusion drawn from the material. It may be wrong.' },
  RECOMMENDATION: { icon: Lightbulb, tone: 'warning', meaning: 'A suggestion, not a fact.' },
};

export function KindBadge({ kind, aiGenerated }: { kind: SessionFindingKind; aiGenerated?: boolean }) {
  const look = KIND_LOOK[kind];
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      <Badge tone={look.tone} title={look.meaning}>
        <look.icon className="size-3" aria-hidden />
        {SESSION_FINDING_KIND_LABELS[kind]}
      </Badge>
      {aiGenerated && (
        <Badge tone="neutral" title="Written by an AI model">
          <Bot className="size-3" aria-hidden />
          AI
        </Badge>
      )}
    </span>
  );
}

/** Confidence as three marks plus the word. */
export function ConfidencePips({ level }: { level: Confidence }) {
  const n = level === 'HIGH' ? 3 : level === 'MEDIUM' ? 2 : 1;
  return (
    <span className="inline-flex items-center gap-1.5 text-xs text-muted" title={`${level.toLowerCase()} confidence`}>
      <span aria-hidden className="flex gap-0.5">
        {[1, 2, 3].map((i) => (
          <span key={i} className={cn('size-1.5 rounded-full', i <= n ? 'bg-primary' : 'bg-border-strong')} />
        ))}
      </span>
      {level.toLowerCase()}
    </span>
  );
}

export function SourceTypeLabel({ type }: { type: SourceType }) {
  return <span>{SOURCE_TYPE_LABELS[type]}</span>;
}
