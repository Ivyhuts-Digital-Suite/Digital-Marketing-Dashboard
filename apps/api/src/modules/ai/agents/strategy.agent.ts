import { Types } from 'mongoose';
import { z } from 'zod';
import { fenceUntrusted, PERMISSIONS } from '@mp/shared';
import { objectIdSchema, strategyCreateSchema } from '@mp/validators';
import { evidenceFromContext, type EvidenceItem } from '../context/context.service';
import { ResearchReportModel, StrategyModel, type Strategy } from '../models/documents.models';
import { AiProviderError } from '../providers/types';
import { crmScopeOf, documentAccess } from '../runtime/tenant';
import { brainForPrompt, type AgentDefinition, type AgentOutput, type AgentServices } from './agent';
import type { AgentRun } from '../runtime/agent-run';
import type { AiTaskKind } from '@mp/shared';
import type { AppContext } from '../../../app-context';
import { intelligenceEvidence } from '../../intelligence/strategy-evidence';

const txt = (max: number) => z.string().max(max);
export const strategyOutputSchema = z.object({
  executiveSummary: txt(2500).min(10),
  businessObjective: txt(1500),
  currentSituation: txt(3000),
  citedEvidenceIds: z.array(z.string().max(10)).max(40),
  targetAudience: txt(2000),
  positioning: txt(2000),
  channelStrategy: z.array(z.object({ channel: txt(80), role: txt(300), rationale: txt(800), evidenceIds: z.array(z.string().max(10)).max(10) })).max(10),
  campaignObjectives: z.array(txt(300)).max(10),
  campaignThemes: z.array(z.object({ theme: txt(120), description: txt(600) })).max(8),
  budgetAllocation: z.array(z.object({ channel: txt(80), share: txt(80), rationale: txt(600) })).max(10),
  kpiTargets: z.array(z.object({ kpi: txt(120), target: txt(160), basis: txt(500) })).max(12),
  timeline: z.array(z.object({ period: txt(80), activities: z.array(txt(300)).max(8) })).max(12),
  risks: z.array(txt(400)).max(10),
  assumptions: z.array(txt(400)).max(12),
  measurementPlan: txt(2000),
  expectedOutcomes: z.array(z.object({ outcome: txt(400), label: z.enum(['ESTIMATE', 'HYPOTHESIS']) })).max(8),
  // M13: unified-intelligence sections
  historicalPerformance: txt(3000).default(''),
  competitorAnalysis: z.object({ summary: txt(2500), differentiation: txt(1500), evidenceIds: z.array(z.string().max(100)).max(15) }).default({ summary: '', differentiation: '', evidenceIds: [] }),
  industryOpportunities: z.array(z.object({ opportunity: txt(400), whyItMatters: txt(600), evidenceIds: z.array(z.string().max(100)).max(8) })).max(8).default([]),
  paidCampaignPlans: z.array(z.object({ name: txt(160), channel: txt(80), objective: txt(300), audience: txt(400), message: txt(500), budgetShare: txt(80), evidenceIds: z.array(z.string().max(100)).max(8) })).max(8).default([]),
  organicPlan: z.array(z.object({ channel: txt(80), approach: txt(500), cadence: txt(120) })).max(8).default([]),
  contentPillars: z.array(z.object({ pillar: txt(120), description: txt(600), audience: txt(300), formats: z.array(txt(60)).max(6), topics: z.array(txt(200)).max(8), evidenceIds: z.array(z.string().max(100)).max(8) })).max(6).default([]),
  videoRecommendations: z.array(z.object({ concept: txt(300), purpose: txt(300), format: txt(120) })).max(6).default([]),
  socialRecommendations: z.array(z.object({ idea: txt(300), platform: txt(60), format: txt(60) })).max(8).default([]),
  seoStrategy: z.object({ focusTopics: z.array(txt(160)).max(10), keywordThemes: z.array(txt(160)).max(10), contentGaps: z.array(txt(300)).max(8), notes: txt(1200) }).default({ focusTopics: [], keywordThemes: [], contentGaps: [], notes: '' }),
  reasoning: txt(3000).default(''),
});
type StrategyOutput = z.output<typeof strategyOutputSchema>;

export const strategyRevisionInputSchema = z.object({ strategyId: objectIdSchema, instructions: z.string().min(3).max(2000) }).strict();

/** Keeps only citations that exist and stores the cited evidence (values come from data). */
export function finalizeStrategy(out: StrategyOutput, evidence: EvidenceItem[]) {
  const known = new Map(evidence.map((e) => [e.id, e]));
  const cited = new Set<string>();
  const keep = (ids: string[]) => ids.filter((id) => known.has(id) && cited.add(id));
  keep(out.citedEvidenceIds);
  const channelStrategy = out.channelStrategy.map((c) => ({ ...c, evidenceIds: keep(c.evidenceIds) }));
  const result = {
    executiveSummary: out.executiveSummary,
    businessObjective: out.businessObjective,
    currentSituation: out.currentSituation,
    targetAudience: out.targetAudience,
    positioning: out.positioning,
    channelStrategy,
    campaignObjectives: out.campaignObjectives,
    campaignThemes: out.campaignThemes,
    budgetAllocation: out.budgetAllocation,
    // Targets are always estimates; the model cannot mark them otherwise.
    kpiTargets: out.kpiTargets.map((k) => ({ ...k, isEstimate: true as const })),
    timeline: out.timeline,
    risks: out.risks,
    assumptions: out.assumptions,
    measurementPlan: out.measurementPlan,
    expectedOutcomes: out.expectedOutcomes,
    historicalPerformance: out.historicalPerformance,
    competitorAnalysis: { ...out.competitorAnalysis, evidenceIds: keep(out.competitorAnalysis.evidenceIds) },
    industryOpportunities: out.industryOpportunities.map((o) => ({ ...o, evidenceIds: keep(o.evidenceIds) })),
    paidCampaignPlans: out.paidCampaignPlans.map((o) => ({ ...o, evidenceIds: keep(o.evidenceIds) })),
    organicPlan: out.organicPlan,
    contentPillars: out.contentPillars.map((o) => ({ ...o, evidenceIds: keep(o.evidenceIds) })),
    videoRecommendations: out.videoRecommendations,
    socialRecommendations: out.socialRecommendations,
    seoStrategy: out.seoStrategy,
    reasoning: out.reasoning,
  };
  // Collected after every section's citations were checked.
  return { ...result, evidence: [...cited].map((id) => known.get(id)!) };
}

/**
 * Strategy Agent: advisory marketing strategies built from the Marketing Brain, research,
 * campaign performance, CRM lead quality and revenue. Every recommendation cites evidence ids;
 * it never creates or changes campaigns.
 */
export const strategyAgent: AgentDefinition = {
  id: 'strategy',
  name: 'Strategy Agent',
  description: 'Evidence-based marketing strategies with channels, budgets, KPIs, risks and assumptions.',
  purpose: 'Turn the organization’s objectives and data into an advisory strategy document.',
  version: '1.0.0',
  operations: {
    STRATEGY: { permissions: [PERMISSIONS.AI_USE, PERMISSIONS.AI_STRATEGY_MANAGE], usesModel: true, inputSchema: strategyCreateSchema },
    STRATEGY_REVISION: { permissions: [PERMISSIONS.AI_USE, PERMISSIONS.AI_STRATEGY_MANAGE], usesModel: true, inputSchema: strategyRevisionInputSchema },
  },
  allowedTools: ['get_marketing_brain', 'get_performance_summary', 'get_campaign_performance', 'get_crm_summary', 'get_pipeline_summary', 'get_revenue_attribution', 'search_research', 'get_approved_strategies'],
  outputSchemas: ['strategy'],
  limits: { maxOutputTokens: 8_000, maxToolRounds: 2, estimatedCalls: 4, estimatedInputTokens: 20_000 },

  run(run, kind, rawInput, services, meta) {
    return runStrategy(null, run, kind, rawInput, services, meta);
  },
};

/** Strategy agent with the unified intelligence (campaign findings, competitors, trends, audiences) as evidence. */
export function strategyAgentFor(ctx: AppContext): AgentDefinition {
  return { ...strategyAgent, version: '1.1.0', run: (run, kind, rawInput, services, meta) => runStrategy(ctx, run, kind, rawInput, services, meta) };
}

async function runStrategy(ctx: AppContext | null, run: AgentRun, kind: AiTaskKind, rawInput: unknown, services: AgentServices, meta: { taskId: Types.ObjectId; requestedBy: Types.ObjectId | null }): Promise<AgentOutput> {
  const org = run.organizationId;
  let previous: Strategy | null = null;
  let input;
  let instructions: string | null = null;
  if (kind === 'STRATEGY_REVISION') {
    const r = strategyRevisionInputSchema.parse(rawInput);
    previous = await StrategyModel.findOne({ _id: new Types.ObjectId(r.strategyId), organizationId: org, ...documentAccess(run.actor.viewer) }).lean<Strategy>();
    if (!previous) throw new AiProviderError('PERMISSION', 'The strategy to revise was not found');
    const prev = previous.inputs as Record<string, unknown>;
    const pick = (k: string) => (prev[k] === null || prev[k] === undefined ? {} : { [k]: prev[k] });
    input = strategyCreateSchema.parse({ title: previous.title, ...pick('objective'), ...pick('audience'), ...pick('channels'), ...pick('horizonMonths'), ...pick('budgetNote'), ...pick('researchIds') });
    instructions = r.instructions;
  } else input = strategyCreateSchema.parse(rawInput);

  await run.progress('context', 10, 'Reading Marketing Brain and performance');
  const context = await services.context.forActor(run.actor);
  const evidence = evidenceFromContext(context);
  const research = input.researchIds?.length
    ? await ResearchReportModel.find({ organizationId: org, _id: { $in: input.researchIds.map((id) => new Types.ObjectId(id)) }, ...documentAccess(run.actor.viewer) }).lean()
    : [];
  for (const r of research) {
    for (const f of r.findings.filter((x) => x.kind === 'SOURCED' || x.kind === 'INTERNAL_DATA').slice(0, 6)) {
      const src = r.sources.find((s) => f.sourceIds.includes(s.id));
      evidence.push({ id: `R${evidence.filter((e) => e.id.startsWith('R')).length + 1}`, label: `Research: ${r.topic}`, value: f.claim, source: src ? `${src.domain} (${src.url})` : 'Organization profile' });
    }
  }
  const intel = ctx ? await intelligenceEvidence(ctx, run.actor) : { evidence: [], notes: [] };
  evidence.push(...intel.evidence);
  const brain = await brainForPrompt(run);
  const evidenceBlock = evidence.length ? evidence.map((e) => `${e.id}: ${e.label} = ${e.value} [${e.source}]`).join('\n') : 'No performance or CRM evidence is available.';
  const system = run.systemPreamble('You are the Strategy Agent of a marketing intelligence platform. Write an advisory marketing strategy. It is a proposal for humans to review; nothing in it is executed automatically.');
  const brief = [
    `Strategy title: ${fenceUntrusted('title', previous?.title ?? (rawInput as { title?: string }).title ?? '', run.boundary, 200).text}`,
    `Business objective: ${fenceUntrusted('objective', input.objective, run.boundary, 1500).text}`,
    input.audience ? `Target audience requested: ${fenceUntrusted('audience', input.audience, run.boundary, 1500).text}` : '',
    input.channels?.length ? `Channels to consider: ${fenceUntrusted('channels', input.channels.join(', '), run.boundary, 800).text}` : '',
    `Time horizon: ${input.horizonMonths} month(s)`,
    input.budgetNote ? `Budget note: ${fenceUntrusted('budget', input.budgetNote, run.boundary, 500).text}` : '',
    `Marketing Brain:\n${brain.text}`,
    `Evidence (cite ids; values are from the organization's data):\n${fenceUntrusted('evidence', evidenceBlock, run.boundary, 20_000).text}`,
    ...context.notes.map((n) => `Note: ${n}`),
    ...intel.notes.map((n) => `Note: ${n}`),
  ]
    .filter(Boolean)
    .join('\n\n');

  await run.progress('gathering', 30, 'Gathering supporting data');
  const gathered = await run.gather(system, brief, strategyAgent.allowedTools);

  await run.progress('writing', 55, 'Writing the strategy');
  const prompt = [
    brief,
    gathered.length ? `Additional data from tools:\n${fenceUntrusted('tool-results', gathered.join('\n'), run.boundary, 20_000).text}` : '',
    previous ? `Previous version of this strategy (revise it):\n${fenceUntrusted('previous-strategy', JSON.stringify(previous.content), run.boundary, 15_000).text}\n\nRequested changes:\n${fenceUntrusted('revision', instructions!, run.boundary, 2000).text}` : '',
    [
      'Requirements:',
      '- Cite evidence ids (E…, R…) for the current situation and every channel recommendation; list all cited ids in citedEvidenceIds.',
      '- Do not invent benchmarks or statistics. If evidence is missing, state the assumption instead.',
      '- KPI targets are estimates; explain the basis of each. Expected outcomes must be labeled ESTIMATE or HYPOTHESIS.',
      '- Budget allocation is a suggestion in shares/percentages; never add amounts across currencies.',
      '- Evidence prefixes: E = performance/CRM, R = research, F = campaign findings (your data), K = competitor observations (public sources), T = market trends (dated sources), A = audience insights, W = Brands to Ads workbook observations (dated; use them as patterns and inspiration, never as verified current market facts).',
      '- historicalPerformance must use F/E evidence; competitorAnalysis only K evidence (say so when there is none); industryOpportunities cite T or R evidence.',
      '- contentPillars, video, social and SEO recommendations must follow from the positioning, audiences and opportunities, and explain why. Never guarantee outcomes; do not invent search volumes or rankings.',
      '- reasoning: explain in plain business language why this strategy fits the evidence, and what remains uncertain.',
    ].join('\n'),
  ]
    .filter(Boolean)
    .join('\n\n');
  const output = await run.structured(system, prompt, strategyOutputSchema, 'strategy');
  const content = finalizeStrategy(output, evidence);

  await run.progress('saving', 90);
  const _id = new Types.ObjectId();
  const crmScope = crmScopeOf(run.actor);
  await StrategyModel.create([
    {
      _id,
      organizationId: org,
      status: 'DRAFT',
      crmScope: previous && previous.crmScope === 'ORG' ? 'ORG' : crmScope,
      createdBy: meta.requestedBy,
      taskId: meta.taskId,
      meta: { provider: run.provider, model: run.model, executionId: run.executionId, contextVersion: context.version || null, generatedAt: new Date(), fallbackFrom: run.fallbackFrom },
      title: previous?.title ?? (rawInput as { title: string }).title,
      rootId: previous?.rootId ?? _id,
      previousId: previous?._id ?? null,
      revision: (previous?.revision ?? 0) + 1,
      inputs: { ...input, revisionInstructions: instructions },
      content,
    },
  ]);
  return { ref: { type: 'Strategy', id: _id }, crmScope };
}

