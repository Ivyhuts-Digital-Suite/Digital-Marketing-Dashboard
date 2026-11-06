import type {
  AttributionConfidence,
  AttributionStatus,
  CompanySize,
  CompanyStatus,
  ConsentState,
  ContactStatus,
  CrmActivityType,
  DealSourceType,
  DealStatus,
  IntegrationProvider,
  LeadSourceType,
  MarketingChannel,
  MeetingStatus,
  RevenueRange,
  StageCategory,
  StageRequirements,
  TaskPriority,
  TaskStatus,
  TaskType,
} from '@mp/shared';
import type { IsoDate } from './domain';

export interface CrmUserRef {
  id: string;
  name: string;
}

/** A linked record. `name` is null and `accessible` false when the viewer cannot see it. */
export interface CrmRecordRef {
  id: string;
  name: string | null;
  accessible: boolean;
}

export interface MoneyDto {
  /** Integer minor units (cents). */
  minor: number;
  /** Exact decimal string, e.g. "1500.00". */
  value: string;
  currency: string;
}

export interface Paginated<T> {
  items: T[];
  pagination: { page: number; limit: number; total: number; totalPages: number };
}

// ── Contacts ────────────────────────────────────────────────────────────────

export interface ContactListItemDto {
  id: string;
  displayName: string;
  email: string | null;
  phone: string | null;
  jobTitle: string | null;
  company: CrmRecordRef | null;
  owner: CrmUserRef | null;
  status: ContactStatus;
  tags: string[];
  lastActivityAt: IsoDate;
  createdAt: IsoDate;
}

export interface LeadLinkDto {
  id: string;
  name: string | null;
  sourceType: LeadSourceType;
  provider: IntegrationProvider | null;
  receivedAt: IsoDate;
  attribution: { status: AttributionStatus; confidence: AttributionConfidence; channel: MarketingChannel; campaign: { id: string; name: string } | null };
  accessible: boolean;
}

export interface ContactDto {
  id: string;
  firstName: string | null;
  lastName: string | null;
  displayName: string;
  emails: Array<{ value: string; label: string | null; primary: boolean }>;
  phones: Array<{ value: string; e164: string | null; label: string | null; primary: boolean }>;
  jobTitle: string | null;
  company: CrmRecordRef | null;
  owner: CrmUserRef | null;
  sharedWith: CrmUserRef[];
  status: ContactStatus;
  tags: string[];
  customFields: Record<string, string | number | boolean | null>;
  communicationPreferences: { email: boolean | null; phone: boolean | null; sms: boolean | null };
  consent: { marketing: ConsentState; text: string | null; method: string; capturedAt: IsoDate | null; fromLead: boolean };
  consentHistory: Array<{ marketing: ConsentState; method: string; capturedAt: IsoDate | null; fromLead: boolean }>;
  leads: LeadLinkDto[];
  deals: Array<{ id: string; title: string; status: DealStatus; amount: MoneyDto | null }>;
  source: { type: 'LEAD' | 'MANUAL'; leadId: string | null; leadSourceType: LeadSourceType | null };
  mergedInto: CrmRecordRef | null;
  lastActivityAt: IsoDate;
  anonymizedAt: IsoDate | null;
  createdBy: CrmUserRef | null;
  createdAt: IsoDate;
  updatedAt: IsoDate;
  version: number;
  possibleDuplicates: Array<{ id: string; displayName: string; reason: string }>;
}

// ── Companies ───────────────────────────────────────────────────────────────

export interface CompanyListItemDto {
  id: string;
  name: string;
  domain: string | null;
  industry: string | null;
  size: CompanySize | null;
  owner: CrmUserRef | null;
  status: CompanyStatus;
  contacts: number;
  openDeals: number;
  tags: string[];
  updatedAt: IsoDate;
}

export interface CompanyDto {
  id: string;
  name: string;
  domain: string | null;
  website: string | null;
  industry: string | null;
  size: CompanySize | null;
  revenueRange: RevenueRange | null;
  address: { line1: string | null; line2: string | null; city: string | null; region: string | null; postalCode: string | null; country: string | null };
  description: string | null;
  owner: CrmUserRef | null;
  sharedWith: CrmUserRef[];
  status: CompanyStatus;
  tags: string[];
  customFields: Record<string, string | number | boolean | null>;
  source: { type: 'LEAD' | 'MANUAL'; leadId: string | null };
  contacts: Array<{ id: string; displayName: string; jobTitle: string | null }>;
  /** Contacts linked to the company that the viewer cannot see. */
  hiddenContacts: number;
  deals: Array<{ id: string; title: string; status: DealStatus; stage: string; amount: MoneyDto | null }>;
  hiddenDeals: number;
  mergedInto: CrmRecordRef | null;
  possibleDuplicates: Array<{ id: string; name: string; reason: string }>;
  createdAt: IsoDate;
  updatedAt: IsoDate;
  version: number;
}

// ── Pipelines & deals ──────────────────────────────────────────────────────

export interface StageDto {
  id: string;
  name: string;
  category: StageCategory;
  probability: number;
  order: number;
  archived: boolean;
  requirements: StageRequirements;
  openDeals: number;
  totalDeals: number;
}

export interface PipelineDto {
  id: string;
  name: string;
  description: string | null;
  isActive: boolean;
  isDefault: boolean;
  stages: StageDto[];
  version: number;
}

export interface DealAttributionDto {
  /** The originating lead the evidence comes from. */
  leadId: string | null;
  original: { status: AttributionStatus; confidence: AttributionConfidence; channel: MarketingChannel; campaign: { id: string; name: string } | null } | null;
  firstTouch: { status: AttributionStatus; campaign: { id: string; name: string } | null } | null;
  lastTouch: { status: AttributionStatus; campaign: { id: string; name: string } | null } | null;
  dealSource: { type: DealSourceType; note: string | null };
}

export interface DealListItemDto {
  id: string;
  title: string;
  company: CrmRecordRef | null;
  primaryContact: CrmRecordRef | null;
  pipeline: { id: string; name: string };
  stage: { id: string; name: string; category: StageCategory };
  status: DealStatus;
  owner: CrmUserRef | null;
  amount: MoneyDto | null;
  weighted: MoneyDto | null;
  currency: string;
  probability: number;
  expectedCloseDate: string | null;
  actualCloseDate: string | null;
  archived: boolean;
  updatedAt: IsoDate;
  version: number;
}

export interface DealDto extends DealListItemDto {
  description: string | null;
  contacts: CrmRecordRef[];
  sharedWith: CrmUserRef[];
  probabilityOverridden: boolean;
  source: { type: DealSourceType; leadId: string | null; note: string | null };
  leads: LeadLinkDto[];
  attribution: DealAttributionDto;
  lostReason: string | null;
  competitor: string | null;
  tags: string[];
  customFields: Record<string, string | number | boolean | null>;
  stageHistory: Array<{
    kind: string;
    from: string | null;
    to: string;
    fromStatus: DealStatus | null;
    toStatus: DealStatus;
    by: CrmUserRef | null;
    at: IsoDate;
    note: string | null;
    amount: MoneyDto | null;
  }>;
  stageEnteredAt: IsoDate;
  createdBy: CrmUserRef | null;
  createdAt: IsoDate;
}

export interface BoardDto {
  pipeline: PipelineDto;
  columns: Array<{
    stage: StageDto;
    deals: DealListItemDto[];
    /** Per-currency totals of the deals in the column (never mixed). */
    totals: Array<{ currency: string; count: number; amount: MoneyDto; weighted: MoneyDto }>;
    /** More deals than shown. */
    truncated: boolean;
  }>;
}

// ── Tasks, meetings, notes, timeline ───────────────────────────────────────

export interface TaskDto {
  id: string;
  title: string;
  description: string | null;
  type: TaskType;
  contact: CrmRecordRef | null;
  company: CrmRecordRef | null;
  deal: CrmRecordRef | null;
  lead: { id: string } | null;
  assignedTo: CrmUserRef | null;
  createdBy: CrmUserRef | null;
  dueAt: IsoDate | null;
  timezone: string;
  priority: TaskPriority;
  status: TaskStatus;
  overdue: boolean;
  completedAt: IsoDate | null;
  reminderAt: IsoDate | null;
  notes: string | null;
  version: number;
  createdAt: IsoDate;
}

export interface MeetingDto {
  id: string;
  title: string;
  description: string | null;
  startAt: IsoDate;
  endAt: IsoDate;
  timezone: string;
  location: string | null;
  meetingUrl: string | null;
  organizer: CrmUserRef | null;
  attendees: CrmUserRef[];
  contacts: CrmRecordRef[];
  company: CrmRecordRef | null;
  deal: CrmRecordRef | null;
  status: MeetingStatus;
  notes: string | null;
  outcome: string | null;
  version: number;
}

export interface TimelineItemDto {
  id: string;
  kind: 'activity' | 'note';
  type: CrmActivityType | 'NOTE';
  occurredAt: IsoDate;
  actor: CrmUserRef | null;
  data: Record<string, unknown>;
  note: { content: string; visibility: string; editedAt: IsoDate | null; version: number; canEdit: boolean } | null;
}

export interface CrmNotificationDto {
  id: string;
  type: 'TASK_REMINDER';
  title: string;
  taskId: string;
  dueAt: IsoDate | null;
  readAt: IsoDate | null;
  createdAt: IsoDate;
}

// ── Conversion ──────────────────────────────────────────────────────────────

export interface ConversionPreviewDto {
  lead: { id: string; name: string | null; email: string | null; phone: string | null; company: string | null; converted: boolean };
  existingConversion: { contact: CrmRecordRef; company: CrmRecordRef | null; deal: CrmRecordRef | null } | null;
  contactMatches: Array<{ id: string; displayName: string; email: string | null; reason: string; accessible: boolean }>;
  companyMatches: Array<{ id: string; name: string; domain: string | null; reason: string }>;
  suggestedCompany: { name: string | null; domain: string | null };
  defaultPipeline: { id: string; name: string; stages: Array<{ id: string; name: string }> } | null;
}

export interface ConversionResultDto {
  contact: CrmRecordRef;
  company: CrmRecordRef | null;
  deal: CrmRecordRef | null;
  alreadyConverted: boolean;
}

// ── Reports ─────────────────────────────────────────────────────────────────

export interface CurrencyAmountDto {
  currency: string;
  amount: MoneyDto;
}

export interface PipelineReportDto {
  currencies: Array<{
    currency: string;
    openCount: number;
    open: MoneyDto;
    weighted: MoneyDto;
    averageOpenDeal: MoneyDto | null;
    byStage: Array<{ pipelineId: string; stageId: string; stage: string; category: StageCategory; count: number; amount: MoneyDto; weighted: MoneyDto }>;
    byPipeline: Array<{ pipelineId: string; pipeline: string; count: number; amount: MoneyDto; weighted: MoneyDto }>;
    expectedByMonth: Array<{ period: string; count: number; amount: MoneyDto; weighted: MoneyDto }>;
    withoutExpectedDate: number;
  }>;
  /** Open deals without an amount (counted, not valued). */
  unvaluedOpenDeals: number;
}

export interface ForecastDto {
  granularity: 'month' | 'quarter';
  periods: string[];
  currencies: Array<{
    currency: string;
    rows: Array<{ period: string; forecastUnweighted: MoneyDto; forecastWeighted: MoneyDto; openDeals: number; closedWon: MoneyDto; wonDeals: number }>;
    totals: { forecastUnweighted: MoneyDto; forecastWeighted: MoneyDto; closedWon: MoneyDto };
  }>;
  /** Open deals whose expected close date is before the range start (overdue forecasts). */
  overdueOpenDeals: number;
}

export interface PerformanceDto {
  range: { from: string; to: string };
  reps: Array<{
    owner: CrmUserRef | null;
    dealsCreated: number;
    won: number;
    lost: number;
    winRate: number | null;
    /** Average days from creation to won close; null below 3 won deals. */
    averageCycleDays: number | null;
    byCurrency: Array<{ currency: string; wonRevenue: MoneyDto; averageWon: MoneyDto | null; openPipeline: MoneyDto; lostValue: MoneyDto }>;
  }>;
  totals: {
    dealsCreated: number;
    won: number;
    lost: number;
    winRate: number | null;
    averageCycleDays: number | null;
    byCurrency: Array<{ currency: string; wonRevenue: MoneyDto; averageWon: MoneyDto | null; openPipeline: MoneyDto; lostValue: MoneyDto }>;
  };
}

export interface AttributionRevenueDto {
  range: { from: string; to: string };
  /** Won deals by the evidence behind their attribution. */
  byEvidence: Array<{ evidence: 'VERIFIED' | 'INFERRED' | 'MANUAL' | 'PARTIAL' | 'UNKNOWN'; currency: string; deals: number; revenue: MoneyDto }>;
  byCampaign: Array<{
    model: 'ORIGINAL' | 'FIRST_TOUCH' | 'LAST_TOUCH';
    campaign: { id: string; name: string; provider: IntegrationProvider } | null;
    currency: string;
    deals: number;
    revenue: MoneyDto;
    leads: number;
  }>;
  bySourceType: Array<{ source: string; currency: string; deals: number; revenue: MoneyDto }>;
  wonDeals: Array<{
    id: string;
    title: string;
    amount: MoneyDto | null;
    actualCloseDate: string | null;
    evidence: 'VERIFIED' | 'INFERRED' | 'MANUAL' | 'PARTIAL' | 'UNKNOWN';
    campaign: { id: string; name: string } | null;
    leadId: string | null;
    contact: CrmRecordRef | null;
  }>;
  notes: string[];
}

export interface CrmOverviewDto {
  tasks: { overdue: number; dueToday: number; upcoming: number };
  myTasks: TaskDto[];
  upcomingMeetings: MeetingDto[];
  pipeline: PipelineReportDto['currencies'];
  recentActivity: Array<TimelineItemDto & { record: { type: string; id: string; name: string | null } }>;
  counts: { contacts: number; companies: number; openDeals: number; leadsUnconverted: number };
}

export interface RetentionDto {
  policy: { inactiveMonths: number | null; anonymizeAfterMonths: number | null };
  lastRunAt: IsoDate | null;
  lastResult: { archived: number; anonymized: number } | null;
  preview: { toArchive: number; toAnonymize: number };
}
