import { PERMISSIONS, type Permission } from '../rbac/permissions';

/**
 * Automated reporting (M9) and marketing chat vocabulary. Reports are assembled from the
 * existing M3–M8 services; every section declares the permissions its data needs, so a
 * report (and a delivery) never contains data the reader could not see in the product.
 */
export const REPORT_SECTIONS = ['marketing_performance', 'campaigns', 'leads', 'attribution', 'pipeline', 'revenue', 'optimization', 'audiences'] as const;
export type ReportSection = (typeof REPORT_SECTIONS)[number];

export const REPORT_SECTION_LABELS: Record<ReportSection, string> = {
  marketing_performance: 'Marketing performance',
  campaigns: 'Campaigns',
  leads: 'Leads',
  attribution: 'Attribution & funnel',
  pipeline: 'CRM pipeline',
  revenue: 'Revenue',
  optimization: 'Optimization',
  audiences: 'Audience intelligence',
};

/** Permissions a reader needs for each section. */
export const REPORT_SECTION_PERMISSIONS: Record<ReportSection, readonly Permission[]> = {
  marketing_performance: [PERMISSIONS.CAMPAIGNS_READ],
  campaigns: [PERMISSIONS.CAMPAIGNS_READ],
  leads: [PERMISSIONS.LEADS_READ],
  attribution: [PERMISSIONS.INSIGHTS_READ, PERMISSIONS.LEADS_READ],
  pipeline: [PERMISSIONS.DEALS_READ, PERMISSIONS.CRM_REPORTS_READ],
  revenue: [PERMISSIONS.DEALS_READ, PERMISSIONS.CRM_REPORTS_READ],
  optimization: [PERMISSIONS.OPTIMIZATION_READ],
  audiences: [PERMISSIONS.AUDIENCES_READ, PERMISSIONS.LEADS_READ],
};

/** Sections built from CRM records (organization-wide data needs org-wide CRM access to read). */
export const CRM_REPORT_SECTIONS: readonly ReportSection[] = ['leads', 'attribution', 'pipeline', 'revenue', 'audiences'];

export const REPORT_RANGE_PRESETS = ['last_7_days', 'last_30_days', 'last_90_days', 'month_to_date', 'last_month'] as const;
export type ReportRangePreset = (typeof REPORT_RANGE_PRESETS)[number] | 'custom';
export const REPORT_RANGE_LABELS: Record<ReportRangePreset, string> = {
  last_7_days: 'Last 7 days',
  last_30_days: 'Last 30 days',
  last_90_days: 'Last 90 days',
  month_to_date: 'Month to date',
  last_month: 'Last month',
  custom: 'Custom range',
};

export interface ReportTemplate {
  key: string;
  name: string;
  description: string;
  sections: ReportSection[];
  rangePreset: Exclude<ReportRangePreset, 'custom'>;
  compare: boolean;
}

export const REPORT_TEMPLATES: readonly ReportTemplate[] = [
  { key: 'executive', name: 'Executive summary', description: 'Marketing performance, attribution, pipeline and revenue in one report.', sections: ['marketing_performance', 'attribution', 'pipeline', 'revenue'], rangePreset: 'last_30_days', compare: true },
  { key: 'marketing', name: 'Marketing performance', description: 'Platform KPIs and campaign results per currency.', sections: ['marketing_performance', 'campaigns'], rangePreset: 'last_7_days', compare: true },
  { key: 'leads_attribution', name: 'Leads & attribution', description: 'CRM leads, sources and campaign attribution.', sections: ['leads', 'attribution'], rangePreset: 'last_30_days', compare: true },
  { key: 'sales', name: 'Sales pipeline & revenue', description: 'Open pipeline and won revenue with attribution evidence.', sections: ['pipeline', 'revenue'], rangePreset: 'last_month', compare: false },
  { key: 'growth', name: 'Optimization & audiences', description: 'Optimization opportunities, executed changes and audience segments.', sections: ['optimization', 'audiences'], rangePreset: 'last_30_days', compare: false },
];

export const REPORT_FREQUENCIES = ['DAILY', 'WEEKLY', 'MONTHLY'] as const;
export type ReportFrequency = (typeof REPORT_FREQUENCIES)[number];
export const REPORT_FORMATS = ['PDF', 'CSV'] as const;
export type ReportFormat = (typeof REPORT_FORMATS)[number];
export const REPORT_RUN_STATUSES = ['QUEUED', 'RUNNING', 'SUCCEEDED', 'PARTIAL', 'FAILED'] as const;
export type ReportRunStatus = (typeof REPORT_RUN_STATUSES)[number];
export const REPORT_DELIVERY_STATUSES = ['SENT', 'FAILED', 'SKIPPED_UNAUTHORIZED', 'SKIPPED_NO_EMAIL'] as const;
export type ReportDeliveryStatus = (typeof REPORT_DELIVERY_STATUSES)[number];
export const MAX_REPORT_RECIPIENTS = 25;
export const MAX_REPORT_RUN_ATTEMPTS = 3;
/** Generated report files are kept for download for this many days. */
export const REPORT_ARTIFACT_RETENTION_DAYS = 30;

/** Calendar day (YYYY-MM-DD) and hour of an instant in a time zone. */
export function zonedParts(date: Date, timeZone: string): { day: string; hour: number; minute: number; weekday: number; dayOfMonth: number } {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short', hourCycle: 'h23' })
      .formatToParts(date)
      .map((p) => [p.type, p.value]),
  );
  const weekday = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(parts.weekday!);
  return { day: `${parts.year}-${parts.month}-${parts.day}`, hour: Number(parts.hour), minute: Number(parts.minute), weekday, dayOfMonth: Number(parts.day) };
}

/** UTC instant of a local wall-clock time (day + hour) in a time zone (DST-aware). */
export function zonedTimeToUtc(day: string, hour: number, timeZone: string): Date {
  const guess = new Date(`${day}T${String(hour).padStart(2, '0')}:00:00Z`);
  // Two passes converge across DST transitions.
  let result = guess;
  for (let i = 0; i < 2; i += 1) {
    const p = zonedParts(result, timeZone);
    const shown = Date.parse(`${p.day}T${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}:00Z`);
    result = new Date(result.getTime() + (guess.getTime() - shown));
  }
  return result;
}

export function isValidTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** Next scheduled run strictly after `after`, at `hour`:00 local time. */
export function nextReportRun(schedule: { frequency: ReportFrequency; hour: number; dayOfWeek: number | null; dayOfMonth: number | null; timezone: string }, after: Date): Date {
  const start = zonedParts(after, schedule.timezone).day;
  for (let i = 0; i < 400; i += 1) {
    const day = new Date(Date.parse(`${start}T00:00:00Z`) + i * 86_400_000).toISOString().slice(0, 10);
    const date = new Date(`${day}T12:00:00Z`);
    const weekday = date.getUTCDay();
    const dom = date.getUTCDate();
    if (schedule.frequency === 'WEEKLY' && weekday !== (schedule.dayOfWeek ?? 1)) continue;
    if (schedule.frequency === 'MONTHLY' && dom !== (schedule.dayOfMonth ?? 1)) continue;
    const at = zonedTimeToUtc(day, schedule.hour, schedule.timezone);
    if (at.getTime() > after.getTime()) return at;
  }
  throw new Error('No next run found');
}

// ── Marketing chat ───────────────────────────────────────────────────────────

/** How a statement in a chat answer is supported. */
export const CHAT_CLAIM_KINDS = ['FACT', 'CALCULATION', 'RESEARCH', 'HYPOTHESIS'] as const;
export type ChatClaimKind = (typeof CHAT_CLAIM_KINDS)[number];
export const CHAT_CLAIM_LABELS: Record<ChatClaimKind, string> = { FACT: 'Verified data', CALCULATION: 'Calculation', RESEARCH: 'External research', HYPOTHESIS: 'Hypothesis' };

/** Places the assistant may point to (fixed list — the model cannot produce arbitrary links). */
export const CHAT_LINKS = {
  optimization: { href: '/intelligence/optimization', label: 'Optimization (proposals need approval)' },
  approvals: { href: '/intelligence/optimization/actions', label: 'Approvals & history' },
  advanced: { href: '/intelligence/advanced', label: 'Advanced Analytics' },
  audience: { href: '/intelligence/audience', label: 'Audience Intelligence' },
  research: { href: '/intelligence/research', label: 'Research' },
  strategy: { href: '/intelligence/strategy', label: 'Strategy' },
  reports: { href: '/reports', label: 'Reports' },
  campaigns: { href: '/campaigns', label: 'All Campaigns' },
  pipeline: { href: '/crm/pipeline', label: 'Pipeline' },
  brain: { href: '/intelligence/brain', label: 'Marketing Brain' },
} as const;
export type ChatLinkKey = keyof typeof CHAT_LINKS;
export const CHAT_LINK_KEYS = Object.keys(CHAT_LINKS) as ChatLinkKey[];

export const CHAT_LIMITS = { maxMessageChars: 2000, maxMessagesPerConversation: 100, historyMessages: 10, retentionDays: 180, maxConversations: 200 } as const;
