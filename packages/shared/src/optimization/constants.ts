/**
 * AI optimization and approved execution vocabulary (M7).
 *
 * Opportunities are computed from measured data; actions are proposals a member must
 * approve before the platform asks the ad provider to apply them. Nothing here executes on
 * its own.
 */

/** The only campaign changes the platform can request. Creation of campaigns, ad sets or ads is out of scope. */
export const OPTIMIZATION_ACTION_TYPES = ['PAUSE_CAMPAIGN', 'RESUME_CAMPAIGN', 'SET_DAILY_BUDGET'] as const;
export type OptimizationActionType = (typeof OPTIMIZATION_ACTION_TYPES)[number];
export const OPTIMIZATION_ACTION_LABELS: Record<OptimizationActionType, string> = {
  PAUSE_CAMPAIGN: 'Pause campaign',
  RESUME_CAMPAIGN: 'Resume campaign',
  SET_DAILY_BUDGET: 'Change daily budget',
};

/**
 * Lifecycle:
 * PENDING_APPROVAL → APPROVED → EXECUTING → SUCCEEDED | FAILED | UNCERTAIN
 * PENDING_APPROVAL → REJECTED | CANCELLED | EXPIRED;  APPROVED → CANCELLED | EXPIRED | FAILED (pre-checks)
 * UNCERTAIN → SUCCEEDED | FAILED (reconciliation against the provider's live state) or stays UNCERTAIN (manual review).
 */
export const OPTIMIZATION_ACTION_STATUSES = ['PENDING_APPROVAL', 'APPROVED', 'EXECUTING', 'SUCCEEDED', 'FAILED', 'UNCERTAIN', 'REJECTED', 'CANCELLED', 'EXPIRED'] as const;
export type OptimizationActionStatus = (typeof OPTIMIZATION_ACTION_STATUSES)[number];
export const OPTIMIZATION_ACTION_STATUS_LABELS: Record<OptimizationActionStatus, string> = {
  PENDING_APPROVAL: 'Awaiting approval',
  APPROVED: 'Approved — queued',
  EXECUTING: 'Executing',
  SUCCEEDED: 'Applied',
  FAILED: 'Failed — not applied',
  UNCERTAIN: 'Outcome uncertain',
  REJECTED: 'Rejected',
  CANCELLED: 'Cancelled',
  EXPIRED: 'Expired',
};
/** Statuses that hold the per-campaign lock (one open action per campaign). */
export const OPEN_ACTION_STATUSES: readonly OptimizationActionStatus[] = ['PENDING_APPROVAL', 'APPROVED', 'EXECUTING', 'UNCERTAIN'];
export const TERMINAL_ACTION_STATUSES: readonly OptimizationActionStatus[] = ['SUCCEEDED', 'FAILED', 'REJECTED', 'CANCELLED', 'EXPIRED'];

/** Why an execution did not apply. */
export const EXECUTION_FAILURE_CATEGORIES = [
  'STALE_STATE',
  'PERMISSION',
  'LIMIT',
  'DISABLED',
  'NOT_SUPPORTED',
  'CONNECTION',
  'PROVIDER_REJECTED',
  'RATE_LIMIT',
  'APPROVAL_EXPIRED',
  'NOT_APPLIED',
  'UNKNOWN',
] as const;
export type ExecutionFailureCategory = (typeof EXECUTION_FAILURE_CATEGORIES)[number];

export const ACTION_EVENT_TYPES = [
  'PROPOSED',
  'APPROVED',
  'REJECTED',
  'CANCELLED',
  'EXPIRED',
  'EXECUTION_STARTED',
  'PRECHECK_FAILED',
  'VALIDATED',
  'APPLY_SENT',
  'SUCCEEDED',
  'FAILED',
  'UNCERTAIN',
  'RECONCILED',
  'ROLLBACK_PROPOSED',
] as const;
export type ActionEventType = (typeof ACTION_EVENT_TYPES)[number];

export const OPPORTUNITY_KINDS = [
  'ZERO_RESULT_SPEND',
  'HIGH_COST_PER_LEAD',
  'BUDGET_LIMITED_PERFORMER',
  'PAUSED_PERFORMER',
  'PERFORMANCE_DECLINE',
  'SPEND_ANOMALY',
  'LOW_LEAD_QUALITY',
  'TRACKING_GAP',
] as const;
export type OpportunityKind = (typeof OPPORTUNITY_KINDS)[number];
export const OPPORTUNITY_KIND_LABELS: Record<OpportunityKind, string> = {
  ZERO_RESULT_SPEND: 'Spend without results',
  HIGH_COST_PER_LEAD: 'High cost per lead',
  BUDGET_LIMITED_PERFORMER: 'Strong performer limited by budget',
  PAUSED_PERFORMER: 'Paused campaign that performed well',
  PERFORMANCE_DECLINE: 'Performance decline',
  SPEND_ANOMALY: 'Spend anomaly',
  LOW_LEAD_QUALITY: 'Low CRM lead quality',
  TRACKING_GAP: 'Platform vs CRM tracking gap',
};

/** Live or synced campaign state used for before/after comparisons. */
export type CampaignDeliveryStatus = 'ACTIVE' | 'PAUSED' | 'REMOVED' | 'UNKNOWN';
export interface CampaignChangeState {
  status?: CampaignDeliveryStatus;
  /** Daily budget in micros of the account currency. */
  dailyBudgetMicros?: number | null;
}

export interface OptimizationLimits {
  executionEnabled: boolean;
  allowedActions: readonly OptimizationActionType[];
  maxBudgetIncreasePercent: number;
  maxBudgetDecreasePercent: number;
  maxActionsPerDay: number;
  campaignCooldownHours: number;
  approvalTtlHours: number;
  /** When true, the member who proposed an action cannot approve it. */
  requireSeparateApprover: boolean;
}

/**
 * Defaults are conservative: execution is OFF until an administrator enables it, budget
 * changes are bounded, and each campaign can be changed at most once per cooldown window.
 */
export const DEFAULT_OPTIMIZATION_LIMITS: OptimizationLimits = {
  executionEnabled: false,
  allowedActions: OPTIMIZATION_ACTION_TYPES,
  maxBudgetIncreasePercent: 30,
  maxBudgetDecreasePercent: 50,
  maxActionsPerDay: 20,
  campaignCooldownHours: 6,
  approvalTtlHours: 72,
  requireSeparateApprover: false,
};

/** Hard ceilings an administrator cannot exceed in settings. */
export const OPTIMIZATION_LIMIT_CEILINGS = { maxBudgetIncreasePercent: 100, maxBudgetDecreasePercent: 90, maxActionsPerDay: 200, approvalTtlHours: 24 * 14, campaignCooldownHours: 24 * 7 } as const;

/** An approved action must start executing within this window, or it expires (stale approval). */
export const APPROVAL_EXECUTION_WINDOW_MINUTES = 30;
/** Reconciliation attempts for an UNCERTAIN action before it is left for manual review. */
export const MAX_RECONCILE_ATTEMPTS = 12;
