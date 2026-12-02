import type {
  Confidence,
  Freshness,
  FreshnessState,
  SessionFindingKind,
  IntakeSourceKind,
  IntegrationRegistryEntry,
  QueryStatus,
  RefreshState,
  ReliabilityTier,
  ResearchCapability,
  ResearchKind,
  ResearchSessionStatus,
  ServiceSource,
  ServiceState,
  SourceType,
  SynthesisStatus,
} from '@mp/shared';
import type { IsoDate } from './domain';
import type { InsightProvenance } from '@mp/shared';

export interface ResearchContextDto {
  country: string | null;
  city: string | null;
  university: string | null;
  intake: string | null;
  topic: string | null;
  keywords: string[];
  competitorIds: string[];
  notes: string | null;
}

export interface ResearchSessionSourceDto {
  /** For Ivyhuts Insight figures: dataset, capture and synchronization times, place and staleness when used. */
  provenance?: InsightProvenance[];
  id: string;
  url: string | null;
  title: string;
  publisher: string | null;
  publishedAt: string | null;
  retrievedAt: IsoDate;
  type: SourceType;
  providerId: string;
  excerpt: string | null;
  reliability: { tier: ReliabilityTier; note: string };
  /** Instruction-like text was found and removed from the excerpt. */
  flagged: boolean;
}

export interface ResearchSessionFindingDto {
  id: string;
  kind: SessionFindingKind;
  text: string;
  confidence: Confidence;
  sourceIds: string[];
  /** For provider metrics: the number itself, so it can be charted or compared. */
  metric: { label: string; value: number; unit: string | null } | null;
  aiGenerated: boolean;
  /** Who verified it, for verified facts. */
  verifiedBy: { name: string; at: IsoDate } | null;
  /** How the statement came about, in one line ("Counted from 42 Ivyhuts listings"). */
  basis: string | null;
}

export interface ResearchRecommendationDto {
  id: string;
  text: string;
  rationale: string | null;
  findingIds: string[];
  kind: 'ACTION' | 'OPPORTUNITY';
  aiGenerated: true;
}

export interface ResearchQueryDto {
  id: string;
  text: string;
  capability: ResearchCapability;
  status: QueryStatus;
  resultCount: number;
  /** Provider that finally answered, if any. */
  providerId: string | null;
  attempts: Array<{ providerId: string; ok: boolean; error: string | null }>;
  /** Why nothing could be done (for example "No web search provider is connected"). */
  reason: string | null;
}

export interface ResearchRunDto {
  id: string;
  trigger: 'create' | 'refresh';
  status: ResearchSessionStatus;
  startedAt: IsoDate;
  finishedAt: IsoDate | null;
  providerIds: string[];
  queries: number;
  sources: number;
  findings: number;
  /** Whether the findings differ from the run before (the basis of "material change"). */
  changed: boolean | null;
  error: string | null;
}

export interface ResearchLinkDto {
  objectiveId: string;
  stepId: string;
  linkedAt: IsoDate;
}

export interface ResearchListItemDto {
  id: string;
  type: ResearchKind;
  title: string;
  status: ResearchSessionStatus;
  context: Pick<ResearchContextDto, 'country' | 'city' | 'university' | 'topic'>;
  freshness: { state: FreshnessState; ageHours: number | null; policy: Freshness };
  dataAsOf: IsoDate | null;
  counts: { sources: number; findings: number; recommendations: number };
  linkedObjectives: number;
  createdBy: { id: string; name: string } | null;
  createdAt: IsoDate;
  updatedAt: IsoDate;
}

export interface ResearchSessionDto extends ResearchListItemDto {
  typeLabel: string;
  context: ResearchContextDto;
  queries: ResearchQueryDto[];
  sources: ResearchSessionSourceDto[];
  findings: ResearchSessionFindingDto[];
  recommendations: ResearchRecommendationDto[];
  summary: string | null;
  /** Whether the summary was written by software from the data or by an AI model. */
  summarySource: 'deterministic' | 'ai';
  limitations: string[];
  followUpQuestions: string[];
  sourceComparison: Array<{ topic: string; agreement: 'agree' | 'conflict' | 'single_source'; note: string; sourceIds: string[] }>;
  runs: ResearchRunDto[];
  refresh: { state: RefreshState; requestedAt: IsoDate | null; error: string | null };
  synthesis: { status: SynthesisStatus; reason: string | null; provider: string | null; model: string | null; at: IsoDate | null };
  links: ResearchLinkDto[];
  error: string | null;
  allowed: { refresh: boolean; link: boolean; verify: boolean; synthesize: boolean };
  version: number;
}

/** What each capability needs and whether it can run now. Used before starting research. */
export interface ResearchAvailabilityDto {
  capabilities: Array<{
    capability: ResearchCapability;
    available: boolean;
    reason: string | null;
    providers: Array<{ id: string; label: string; available: boolean; reason: string | null; cost: 'free' | 'low' | 'metered'; reliability: number }>;
  }>;
  synthesis: { available: boolean; reason: string | null };
  types: Array<{ type: ResearchKind; label: string; description: string; freshness: Freshness; willRun: ResearchCapability[]; unavailable: ResearchCapability[] }>;
}

export interface ResearchSettingsDto {
  freshness: Partial<Record<ResearchKind, Freshness>>;
  /** Defaults per category, for display next to the overrides. */
  defaults: Record<ResearchKind, Freshness>;
  providerOrder: string[];
  limits: { maxAttemptsPerQuery: number; providerCallsPerHour: number; maxQueriesPerRun: number };
  synthesisEnabled: boolean;
  version: number;
}

export interface IntakeRecordDto {
  id: string;
  country: string;
  university: string | null;
  program: string | null;
  /** E.g. "September intake". */
  name: string;
  kind: IntakeSourceKind;
  kindLabel: string;
  /** Estimates are always shown as estimates. */
  estimated: boolean;
  monthFrom: number;
  monthTo: number;
  startDate: string | null;
  applicationDeadline: string | null;
  demandContext: string | null;
  geography: string | null;
  confidence: Confidence;
  sourceUrl: string | null;
  sourceTitle: string | null;
  researchSessionId: string | null;
  lastVerifiedAt: IsoDate | null;
  verifiedBy: string | null;
  notes: string | null;
  history: Array<{ at: IsoDate; by: string | null; change: string }>;
  createdBy: string | null;
  createdAt: IsoDate;
  updatedAt: IsoDate;
  version: number;
}

export interface IntakeOverviewDto {
  country: string;
  records: IntakeRecordDto[];
  /** What is on file, by source class, so a reader sees how much is official versus estimated. */
  coverage: Array<{ kind: IntakeSourceKind; label: string; count: number }>;
  note: string;
}

export interface InsightStatusDto {
  configured: boolean;
  reachable: boolean | null;
  reason: string | null;
  baseHost: string | null;
  /** Dataset provenance reported by the Ivyhuts website (for example "curated-fallback"). */
  datasetSource: string | null;
  datasetUpdatedAt: IsoDate | null;
}

export interface InsightLocationsDto {
  countries: Array<{ name: string; cityCount: number }>;
  cities: Array<{ name: string; country: string }>;
  universities: Array<{ name: string; city: string | null; country: string | null; curated: boolean }>;
  datasetSource: string | null;
  datasetUpdatedAt: IsoDate | null;
}

export interface InsightResidenceDto {
  id: string;
  name: string;
  /** The listing's page slug on the Ivyhuts website, when the data provides one. */
  slug: string | null;
  city: string;
  country: string | null;
  price: { amount: number; currency: string | null; period: string | null } | null;
  priceWeekly: number | null;
  rating: number | null;
  roomType: string | null;
  distanceToCentreKm: number | null;
  nearbyUniversities: string[];
  amenities: string[];
  billsIncluded: boolean;
  offerText: string | null;
  available: boolean;
}

export interface InsightInventoryDto {
  scope: { country: string | null; cities: string[] };
  residences: InsightResidenceDto[];
  summary: {
    count: number;
    available: number;
    billsIncluded: number;
    withOffers: number;
    /** Per currency, from provider-reported weekly-equivalent prices. */
    priceWeekly: Array<{ currency: string; min: number; median: number; max: number; samples: number }>;
    topAmenities: Array<{ name: string; count: number }>;
    universities: Array<{ name: string; count: number }>;
    byCity: Array<{ city: string; count: number }>;
  };
  /** The Ivyhuts endpoint's own status ("complete", "partial" ...) when it reports one. */
  upstreamStatus: string | null;
  fetchedAt: IsoDate;
}

export interface CompetitorOverviewDto {
  competitors: Array<{ id: string; name: string; website: string | null; markets: string[]; positioning: string | null; ads: { total: number; active: number; lastCollectedAt: IsoDate | null }; latestSnapshotAt: IsoDate | null }>;
}

export interface CompetitorPatternsDto {
  competitor: { id: string; name: string; website: string | null; socialHandles: Record<string, string> };
  ads: { total: number; active: number; formats: Array<{ key: string; count: number }>; platforms: Array<{ key: string; count: number }>; callsToAction: Array<{ key: string; count: number }>; repeatedHeadlines: Array<{ key: string; count: number }>; destinations: Array<{ key: string; count: number }>; countries: Array<{ key: string; count: number }> };
  themes: Array<{ aspect: string; text: string; capturedAt: IsoDate }>;
  analysis: { generatedAt: IsoDate; summary: string; findings: Array<{ layer: string; theme: string; text: string; confidence: string }> } | null;
  limitations: string[];
}

export interface IntegrationHealthDto {
  entry: IntegrationRegistryEntry;
  availability: 'available' | 'planned';
  state: ServiceState | 'NOT_BUILT';
  source: ServiceSource;
  /** Newest proof that the connection worked, from a real test or sync. */
  lastSuccessAt: IsoDate | null;
  lastError: { at: IsoDate; category: string | null; message: string } | null;
  lastTest: { at: IsoDate; ok: boolean; message: string } | null;
  /** For account connections: how many accounts and their states. */
  connections: Array<{ id: string; name: string; state: string; lastSuccessAt: IsoDate | null; lastError: string | null; scopes: string[] }> | null;
  /** Where to set it up. */
  setupPath: string | null;
}

export interface IntegrationHistoryItemDto {
  id: string;
  action: string;
  at: IsoDate;
  actor: string | null;
  /** Field names that changed, never values. */
  detail: string[];
}
