import type { Types } from 'mongoose';
import type { z } from 'zod';
import { BRAIN_ITEM_LABELS, BRAIN_PROFILE_LABELS, FACT_ORIGIN_LABELS, fenceUntrusted, metricDefinition, type AiAgentId, type AiTaskKind, type BrainProfileField, type CrmScope, type MetricKey, type Permission } from '@mp/shared';
import type { AiConfig } from '@mp/config/server-env';
import type { AiContextService } from '../context/context.service';
import { BrainItemModel, BrainProfileModel, type BrainItem, type BrainProfile } from '../models/brain.models';
import type { AgentRun, RunLimits } from '../runtime/agent-run';
import { formatMicros } from '../runtime/tenant';
import type { SearchProvider } from '../search/search';
import type { ToolName } from '../tools/registry';

export interface AgentServices {
  context: AiContextService;
  search: SearchProvider | null;
  config: AiConfig;
}

export interface AgentOutput {
  ref: { type: 'ResearchReport' | 'Strategy' | 'AnalysisReport' | 'BrainProfile' | 'OptimizationRun' | 'ChatConversation' | 'ContentItem' | 'CompetitorSnapshot' | 'Competitor' | 'CompetitorAnalysis' | 'TrendScan' | 'VideoProject' | 'ResearchSession' | 'ObjectiveInstance' | 'BlogAiSuggestion' | 'VideoAiSuggestion' | 'UgcFootage' | 'LinkedInOpportunity' | 'MetaOpportunity'; id: Types.ObjectId };
  crmScope: CrmScope;
}

/**
 * Initial review status of a generated document. Work started by a member begins as a draft they
 * edit; work started automatically (no requester) is ready for approval, so the dashboard shows
 * it in the review queue straight away.
 */
export const autoStatus = (requestedBy: Types.ObjectId | null) => (requestedBy ? ('DRAFT' as const) : ('PENDING_REVIEW' as const));

export interface AgentOperation {
  permissions: Permission[];
  /** False for deterministic operations (no provider call, no budget reservation). */
  usesModel: boolean;
  inputSchema: z.ZodType;
}

/**
 * A specialist agent: identity, purpose, operations with required permissions and input
 * schemas, the tools it may use, limits and a version recorded on every execution.
 */
export interface AgentDefinition {
  id: AiAgentId;
  name: string;
  description: string;
  purpose: string;
  version: string;
  operations: Partial<Record<AiTaskKind, AgentOperation>>;
  allowedTools: readonly ToolName[];
  outputSchemas: string[];
  limits: RunLimits & { estimatedCalls: number; estimatedInputTokens: number };
  run(run: AgentRun, kind: AiTaskKind, input: unknown, services: AgentServices, meta: { taskId: Types.ObjectId; requestedBy: Types.ObjectId | null }): Promise<AgentOutput>;
}

/** Marketing Brain facts for a prompt, each labeled with origin and verification, fenced as data. */
export async function brainForPrompt(run: AgentRun): Promise<{ text: string; verified: number; total: number }> {
  const org = run.organizationId;
  const [profile, items] = await Promise.all([
    BrainProfileModel.findOne({ organizationId: org }).lean<BrainProfile>(),
    BrainItemModel.find({ organizationId: org, archivedAt: null, verification: { $ne: 'REJECTED' } }).sort({ kind: 1, createdAt: 1 }).limit(120).lean<BrainItem[]>(),
  ]);
  const lines: string[] = [];
  let verified = 0;
  let total = 0;
  for (const [key, f] of Object.entries(profile?.fields ?? {})) {
    if (!f?.value || f.verification === 'REJECTED') continue;
    total += 1;
    if (f.verification === 'VERIFIED') verified += 1;
    lines.push(`- ${BRAIN_PROFILE_LABELS[key as BrainProfileField] ?? key}: ${f.value} [${f.verification === 'VERIFIED' ? 'verified' : 'unverified'}; ${FACT_ORIGIN_LABELS[f.origin]}]`);
  }
  for (const i of items) {
    total += 1;
    if (i.verification === 'VERIFIED') verified += 1;
    lines.push(`- ${BRAIN_ITEM_LABELS[i.kind]}: ${i.title}${i.description ? ` — ${i.description}` : ''} [${i.verification === 'VERIFIED' ? 'verified' : 'unverified'}; ${FACT_ORIGIN_LABELS[i.origin]}]`);
  }
  const body = lines.length ? lines.join('\n') : 'No business profile information has been provided yet.';
  return { text: fenceUntrusted('marketing-brain', body, run.boundary, 20_000).text, verified, total };
}

/** Human-readable value of an M3 metric (money metrics are micros in the account currency). */
export function formatMetric(key: MetricKey, value: number | null, currency: string): string | null {
  if (value === null || value === undefined) return null;
  const unit = metricDefinition(key).unit;
  if (unit === 'currency') return `${formatMicros(value, currency)} ${currency}`;
  if (unit === 'percent') return `${value.toFixed(2)}%`;
  if (unit === 'ratio') return value.toFixed(2);
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}
