import type { ChatClaimKind, ReportDeliveryStatus, ReportFormat, ReportFrequency, ReportRunStatus, ReportSection } from '@mp/shared';
import type { IsoDate } from './domain';
import type { GenerationMetaDto } from './ai';

/** Where a number comes from — platform-reported, CRM records, or computed by the platform. */
export type ReportValueOrigin = 'PLATFORM' | 'CRM' | 'COMPUTED';

export interface ReportKpiDto {
  label: string;
  /** Formatted value, or null when unavailable (never shown as zero). */
  value: string | null;
  previous: string | null;
  changePercent: number | null;
  origin: ReportValueOrigin;
  currency: string | null;
}

export interface ReportTableDto {
  title: string;
  columns: string[];
  rows: Array<Array<string | null>>;
  note: string | null;
}

export interface ReportChartDto {
  title: string;
  /** Horizontal bars (label → value); values in one unit and one currency only. */
  points: Array<{ label: string; value: number | null; display: string | null }>;
  origin: ReportValueOrigin;
}

export interface ReportSectionDto {
  key: ReportSection;
  title: string;
  included: boolean;
  /** Why the section is not included (no permission, no data). */
  reason: string | null;
  kpis: ReportKpiDto[];
  tables: ReportTableDto[];
  charts: ReportChartDto[];
  explanations: string[];
  sources: string[];
  limitations: string[];
}

export interface ReportDocumentDto {
  title: string;
  organizationName: string;
  range: { from: string; to: string };
  comparison: { from: string; to: string } | null;
  filters: { providers: string[]; currency: string | null };
  generatedAt: IsoDate;
  generatedFor: string;
  timezone: string;
  crmScope: 'ORG' | 'OWN' | 'NONE';
  sections: ReportSectionDto[];
  limitations: string[];
}

export interface ReportDefinitionDto {
  id: string;
  description: string | null;
  config: Record<string, unknown> & { title: string; sections: ReportSection[] };
  createdBy: { id: string; name: string } | null;
  updatedAt: IsoDate;
  version: number;
}

export interface ReportScheduleDto {
  id: string;
  name: string;
  config: Record<string, unknown> & { title: string; sections: ReportSection[] };
  frequency: ReportFrequency;
  hour: number;
  dayOfWeek: number | null;
  dayOfMonth: number | null;
  timezone: string;
  recipients: Array<{ id: string; name: string; email: string; authorized: boolean; reason: string | null }>;
  formats: ReportFormat[];
  enabled: boolean;
  nextRunAt: IsoDate | null;
  lastRunAt: IsoDate | null;
  owner: { id: string; name: string } | null;
  version: number;
}

export interface ReportRunDto {
  id: string;
  scheduleId: string | null;
  scheduleName: string | null;
  title: string;
  status: ReportRunStatus;
  scheduledFor: IsoDate | null;
  startedAt: IsoDate | null;
  finishedAt: IsoDate | null;
  attempts: number;
  range: { from: string; to: string } | null;
  formats: ReportFormat[];
  available: boolean;
  deliveries: Array<{ recipient: { id: string; name: string }; status: ReportDeliveryStatus; at: IsoDate; reason: string | null }>;
  error: string | null;
}

// ── Chat ─────────────────────────────────────────────────────────────────────

export interface ChatSourceDto {
  id: string;
  tool: string;
  label: string;
  range: { from: string; to: string } | null;
}

export interface ChatMessageDto {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  status: 'PENDING' | 'DONE' | 'FAILED';
  createdAt: IsoDate;
  taskId: string | null;
  claims: Array<{ text: string; kind: ChatClaimKind; sourceIds: string[] }>;
  sources: ChatSourceDto[];
  links: Array<{ href: string; label: string }>;
  followUps: string[];
  /** Proposed workflows (confirmed by the member in the normal form; never executed by chat). */
  actions: Array<{ type: 'CREATE_STRATEGY' | 'CREATE_BRIEF' | 'PLAN_VIDEO' | 'SCAN_TRENDS'; label: string; title: string; objective: string; topic: string }>;
  meta: GenerationMetaDto | null;
  error: string | null;
}

export interface ChatConversationDto {
  id: string;
  title: string;
  createdAt: IsoDate;
  updatedAt: IsoDate;
  messages: ChatMessageDto[];
}

export interface ChatConversationListItemDto {
  id: string;
  title: string;
  updatedAt: IsoDate;
  messageCount: number;
}
