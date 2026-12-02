import { Types } from 'mongoose';
import { z } from 'zod';
import { ASSUMPTION_STATES, CONFIDENCE_LEVELS, fenceUntrusted, PERMISSIONS, STRATEGY_INSIGHT_LAYERS, STRATEGY_PRIORITIES, type ConfidenceLevel } from '@mp/shared';
import { objectIdSchema, strategyCreateSchema } from '@mp/validators';
import { evidenceFromContext, type EvidenceItem } from '../context/context.service';
import { ResearchReportModel, StrategyModel, type Strategy } from '../models/documents.models';
import { AiProviderError } from '../providers/types';
import { crmScopeOf, documentAccess } from '../runtime/tenant';
import { autoStatus, brainForPrompt, type AgentDefinition, type AgentOutput, type AgentServices } from './agent';
import type { AgentRun } from '../runtime/agent-run';
import type { AiTaskKind } from '@mp/shared';
import type { AppContext } from '../../../app-context';
import { intelligenceEvidence } from '../../intelligence/strategy-evidence';
import { StrategyAssessmentModel } from '../../intelligence/strategise/assessment.model';

const txt = (max: number) => z.string().max(max);
const NL = String.fromCharCode(10);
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
  // Strategise: a strategy is a coordinated direction with prioritised initiatives, not a list of tips.
  priority: z.enum(STRATEGY_PRIORITIES).default('MEDIUM'),
  initiatives: z
    .array(
      z.object({
        id: txt(200),
        title: txt(160),
        objective: txt(400),
        priority: z.enum(STRATEGY_PRIORITIES),
        rationale: txt(600),
        channels: z.array(txt(80)).max(6),
        kpis: z.array(txt(160)).max(5),
        dependencies: z.array(txt(200)).max(5),
        phase: txt(80),
        evidenceIds: z.array(z.string().max(100)).max(8),
        recommendationRefIds: z.array(z.string().max(24)).max(8),
      }),
    )
    .max(8)
    .default([]),
  roadmap: z.array(z.object({ phase: txt(80), timeframe: txt(80), focus: txt(400), initiativeIds: z.array(txt(24)).max(8) })).max(6).default([]),
  keyInsights: z.array(z.object({ text: txt(500), layer: z.enum(STRATEGY_INSIGHT_LAYERS), evidenceIds: z.array(z.string().max(100)).max(6) })).max(12).default([]),
  confidence: z.object({ level: z.enum(CONFIDENCE_LEVELS), rationale: txt(600) }).default({ level: 'LOW', rationale: '' }),
  limitations: z.array(txt(400)).max(8).default([]),
  /** Revisions only: what changed against the previous version and the evidence for each change. */
  changeSummary: z.object({ changes: z.array(txt(300)).max(10), reasons: z.array(txt(300)).max(10), evidenceIds: z.array(z.string().max(100)).max(10) }).default({ changes: [], reasons: [], evidenceIds: [] }),
  /** Revisions only: which assumptions of the previous version the new evidence supports or contradicts. */
  assumptionChecks: z.array(z.object({ assumption: txt(300), status: z.enum(ASSUMPTION_STATES), note: txt(400), evidenceIds: z.array(z.string().max(100)).max(6) })).max(10).default([]),
});
type StrategyOutput = z.output<typeof strategyOutputSchema>;

export const strategyRevisionInputSchema = z.object({ strategyId: objectIdSchema, instructions: z.string().min(3).max(2000), origin: z.enum(['AUTO', 'MANUAL']).optional(), assessmentId: objectIdSchema.optional(), limitations: z.array(z.string().max(300)).max(8).optional() }).strict();

/** Keeps only citations that exist and stores the cited evidence (values come from data). */
export interface FinalizeOptions {
  /** Evidence id (P…) to the stored approved recommendation it stands for. */
  recommendationRefs?: Record<string, string>;
  /** True when the strategy revises an earlier one (change summary and assumption checks are kept). */
  revision?: boolean;
  /** Limits the evidence assessment found; they are always disclosed in the strategy. */
  limitations?: string[];
  /** The evidence assessment found only thin evidence, so confidence cannot be high. */
  limited?: boolean;
}

const CONFIDENCE_RANK: Record<ConfidenceLevel, number> = { LOW: 0, MEDIUM: 1, HIGH: 2 };
/** Your own data, analysis and research can support a claim; competitor or trend evidence alone cannot make a strategy high confidence. */
const DATA_BACKED = /^(E|F|N|R)\d+$/;

export function finalizeStrategy(out: StrategyOutput, evidence: EvidenceItem[], opts: FinalizeOptions = {}) {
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
  // Initiatives: citations must exist, recommendation links must point to stored approved recommendations.
  const refs = opts.recommendationRefs ?? {};
  const seen = new Set<string>();
  const initiatives = out.initiatives.map((i, n) => {
    let id = i.id && !seen.has(i.id) ? i.id : `I${n + 1}`;
    while (seen.has(id)) id = `${id}x`;
    seen.add(id);
    const recommendationIds = [...new Set(i.recommendationRefIds.map((r) => refs[r]).filter((x): x is string => Boolean(x)))];
    return { id, title: i.title, objective: i.objective, priority: i.priority, rationale: i.rationale, channels: i.channels, kpis: i.kpis, dependencies: i.dependencies, phase: i.phase, evidenceIds: keep(i.evidenceIds), recommendationIds };
  });
  const roadmap = out.roadmap.map((r) => ({ ...r, initiativeIds: r.initiativeIds.filter((id) => seen.has(id)) }));
  // A statement may be called verified only when it cites real evidence; otherwise it is downgraded, never kept.
  const keyInsights = out.keyInsights.map((k) => {
    const evidenceIds = keep(k.evidenceIds);
    const layer = k.layer === 'VERIFIED' && evidenceIds.length === 0 ? ('HYPOTHESIS' as const) : k.layer;
    return { text: k.text, layer, evidenceIds };
  });
  const assumptionChecks = opts.revision ? out.assumptionChecks.map((a) => ({ ...a, evidenceIds: keep(a.evidenceIds), status: a.status !== 'UNCERTAIN' && keep(a.evidenceIds).length === 0 ? ('UNCERTAIN' as const) : a.status })) : [];
  const changeSummary = opts.revision ? { ...out.changeSummary, evidenceIds: keep(out.changeSummary.evidenceIds) } : { changes: [], reasons: [], evidenceIds: [] };

  // Collected after every section's citations were checked.
  const citedEvidence = [...cited].map((id) => known.get(id)!);
  const dataBacked = citedEvidence.filter((e) => DATA_BACKED.test(e.id)).length;
  const cap: ConfidenceLevel = citedEvidence.length >= 6 && dataBacked >= 3 && !opts.limited ? 'HIGH' : citedEvidence.length >= 3 && dataBacked >= 1 ? 'MEDIUM' : 'LOW';
  const level = CONFIDENCE_RANK[out.confidence.level] <= CONFIDENCE_RANK[cap] ? out.confidence.level : cap;
  const limitations = [...new Set([...(opts.limitations ?? []), ...out.limitations])].slice(0, 12);
  return {
    ...result,
    evidence: citedEvidence,
    priority: out.priority,
    initiatives,
    roadmap,
    keyInsights,
    confidence: { level, rationale: out.confidence.rationale },
    limitations,
    changeSummary,
    assumptionChecks,
  };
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
  allowedTools: ['get_marketing_brain', 'get_performance_summary', 'get_campaign_performance', 'get_crm_summary', 'get_pipeline_summary', 'get_revenue_attribution', 'search_research', 'get_approved_strategies', 'get_competitor_intelligence'],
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
    input = strategyCreateSchema.parse({ title: previous.title, ...pick('objective'), ...pick('audience'), ...pick('channels'), ...pick('horizonMonths'), ...pick('budgetNote'), ...pick('researchIds'), ...(r.origin && { origin: r.origin }), ...(r.assessmentId && { assessmentId: r.assessmentId }), ...(r.limitations?.length && { limitations: r.limitations }) });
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
  const intel = ctx ? await intelligenceEvidence(ctx, run.actor, [(rawInput as { title?: string }).title, input.objective, input.audience].filter(Boolean).join(' ')) : { evidence: [], notes: [], refs: {} as Record<string, string> };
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
    input.limitations?.length ? `Evidence limits you must disclose in the strategy (limitations) and respect in every claim:${NL}${fenceUntrusted('limits', input.limitations.map((l) => `- ${l}`).join(NL), run.boundary, 2500).text}` : '',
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
      '- I = Ivyhuts Insight figures (observed listed inventory and asking prices). State them as observations with their capture date, keep your recommendations separate, and never present them as student demand, intake or growth.',
      '- historicalPerformance must use F/E evidence; competitorAnalysis only K evidence (say so when there is none); industryOpportunities cite T or R evidence.',
      '- contentPillars, video, social and SEO recommendations must follow from the positioning, audiences and opportunities, and explain why. Never guarantee outcomes; do not invent search volumes or rankings.',
      '- reasoning: explain in plain business language why this strategy fits the evidence, and what remains uncertain.',
      '- Evidence prefixes also include N = what the Analyse stage observed (computed from your own data) and P = recommendations a member already approved.',
      '- A strategy is a coordinated direction, not a list of tips. Write 3 to 6 initiatives, each with a priority (HIGH/MEDIUM/LOW), the objective it serves, rationale, channels, KPIs it should move, dependencies and a phase. Cite evidence ids on every initiative. Use short ids I1, I2… and reference them in the roadmap, which orders initiatives into phases.',
      '- Group approved recommendations (P ids) under the initiative they belong to using recommendationRefIds. Do not turn each recommendation into its own initiative. Leave recommendationRefIds empty when none fits.',
      '- keyInsights: each statement is labelled VERIFIED (computed from cited data), INTERPRETATION (your reading of cited data), HYPOTHESIS (a possible cause or opportunity to test) or ASSUMPTION (something you rely on without evidence). Only VERIFIED statements may be stated as fact, and they must cite evidence. Never present correlation as proven cause.',
      '- If there is no paid advertising history, do not invent performance, benchmarks or budgets: base channel and message direction on research, competitors, trends and the business context, and say so in limitations.',
      '- Competitor ads show what competitors say, not what works. Never call a competitor message effective or successful, and never infer their spend, reach or results. Use competitor evidence only for differentiation, and never to copy.',
      '- Give an overall priority, a confidence level with a rationale that names what limits it, and limitations that state what the strategy could not use. Expected outcomes are hypotheses or estimates, never guarantees.',
      previous ? '- This is a revision. Fill changeSummary (what changed against the previous version and why, citing evidence) and assumptionChecks (for each assumption of the previous version, VALIDATED or INVALIDATED only when new cited evidence supports it, otherwise UNCERTAIN). Do not silently drop approved direction: say what you changed and why.' : '- This is a first version: leave changeSummary and assumptionChecks empty.',
    ].join('\n'),
  ]
    .filter(Boolean)
    .join('\n\n');
  const output = await run.structured(system, prompt, strategyOutputSchema, 'strategy');
  const content = finalizeStrategy(output, evidence, { recommendationRefs: intel.refs, revision: Boolean(previous), ...(input.limitations?.length && { limitations: input.limitations, limited: true }) });

  await run.progress('saving', 90);
  const _id = new Types.ObjectId();
  const crmScope = crmScopeOf(run.actor);
  await StrategyModel.create([
    {
      _id,
      organizationId: org,
      // Automatically generated strategies go straight to review; a member's draft starts as a draft.
      status: input.origin === 'AUTO' ? ('PENDING_REVIEW' as const) : autoStatus(meta.requestedBy),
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
  // Link and release the assessment that started this generation, so the next one may begin.
  if (input.assessmentId) await StrategyAssessmentModel.updateOne({ _id: new Types.ObjectId(input.assessmentId), organizationId: org }, { $set: { strategyId: _id, activeKey: null } });
  return { ref: { type: 'Strategy', id: _id }, crmScope };
}

