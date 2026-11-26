/** Limits and vocabularies for automatic strategy generation (the Strategise stage). */
export const STRATEGISE_LIMITS = {
  /** Automatic generation or reassessment never runs more often than this per organization. */
  minAutoIntervalHours: 24,
  /** Strategies created automatically and still waiting for a decision. Further ones wait for a decision. */
  maxPendingAuto: 2,
  /** Automatic strategy tasks per rolling 30 days. */
  maxAutoPer30Days: 6,
  /** Manual reassessments per organization per day. */
  manualPerDay: 5,
  /** A strategy older than this is flagged as possibly stale even when nothing newer exists. */
  staleDays: 60,
} as const;

export const ASSESSMENT_TRIGGERS = ['SCHEDULE', 'VISIT', 'MANUAL'] as const;
export type AssessmentTrigger = (typeof ASSESSMENT_TRIGGERS)[number];

/** What a strategic assessment decided. */
export const ASSESSMENT_DECISIONS = ['GENERATED', 'REVISION_PROPOSED', 'NO_CHANGE', 'INSUFFICIENT', 'SKIPPED', 'FAILED'] as const;
export type AssessmentDecision = (typeof ASSESSMENT_DECISIONS)[number];
export const ASSESSMENT_DECISION_LABELS: Record<AssessmentDecision, string> = {
  GENERATED: 'Strategy generated',
  REVISION_PROPOSED: 'Revision proposed',
  NO_CHANGE: 'No meaningful change',
  INSUFFICIENT: 'Not enough evidence',
  SKIPPED: 'Waiting',
  FAILED: 'Generation failed',
};

/** How a statement in a strategy is supported. */
export const STRATEGY_INSIGHT_LAYERS = ['VERIFIED', 'INTERPRETATION', 'HYPOTHESIS', 'ASSUMPTION'] as const;
export type StrategyInsightLayer = (typeof STRATEGY_INSIGHT_LAYERS)[number];
export const STRATEGY_PRIORITIES = ['HIGH', 'MEDIUM', 'LOW'] as const;
export type StrategyPriority = (typeof STRATEGY_PRIORITIES)[number];
export const ASSUMPTION_STATES = ['VALIDATED', 'INVALIDATED', 'UNCERTAIN'] as const;
export type AssumptionState = (typeof ASSUMPTION_STATES)[number];

/** Evidence id prefixes and where each comes from, so a citation can link back to its stage. */
export const EVIDENCE_PREFIX_SOURCES: Record<string, { label: string; href: string }> = {
  E: { label: 'Performance and CRM data', href: '/workflow/analyse' },
  F: { label: 'Analyse: campaign findings', href: '/workflow/analyse' },
  N: { label: 'Analyse: AI analysis', href: '/workflow/analyse' },
  K: { label: 'Discover: competitors', href: '/workflow/discover' },
  T: { label: 'Discover: market trends', href: '/intelligence/trends' },
  R: { label: 'Discover: research', href: '/intelligence/research' },
  A: { label: 'Audience insights', href: '/intelligence/audience' },
  W: { label: 'Market workbook', href: '/intelligence/market-workbook' },
  P: { label: 'Approved recommendations', href: '/intelligence/recommendations' },
};
