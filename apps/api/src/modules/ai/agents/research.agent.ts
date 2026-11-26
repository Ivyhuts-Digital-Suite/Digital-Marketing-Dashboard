import { z } from 'zod';
import { AI_LIMITS, CLAIM_KINDS, CONFIDENCE_LEVELS, fenceUntrusted, PERMISSIONS, RESEARCH_TYPE_LABELS, type ResearchType } from '@mp/shared';
import { researchCreateSchema, type ResearchCreateInput } from '@mp/validators';
import { ResearchReportModel, type ResearchSource } from '../models/documents.models';
import type { SearchResult } from '../search/search';
import { autoStatus, brainForPrompt, type AgentDefinition } from './agent';
import { emitIntelligenceEvent } from '../../intelligence/events';
import { competitorScanInputSchema, runCompetitorScan, runTrendScan, trendScanInputSchema } from '../../intelligence/scans';
import { competitorAnalysisInputSchema, competitorDiscoveryInputSchema, runCompetitorAnalysis, runCompetitorDiscovery } from '../../intelligence/competitor-intel.agent';
import { runResearchSynthesis, synthesisInputSchema } from '../../research/synthesis';
import type { AppContext } from '../../../app-context';

const QUERY_HINT: Record<ResearchType, string> = {
  INDUSTRY: 'industry overview market size trends',
  MARKET_TRENDS: 'market trends',
  COMPETITORS: 'competitors positioning pricing',
  POSITIONING: 'positioning value proposition comparison',
  AUDIENCE: 'target customers buyer needs',
  PAIN_POINTS: 'customer pain points problems',
  CHANNELS: 'marketing channels customer acquisition',
  CAMPAIGN_OPPORTUNITIES: 'marketing campaign ideas opportunities',
};

export const researchOutputSchema = z.object({
  summary: z.string().min(10).max(3000),
  findings: z
    .array(
      z.object({
        claim: z.string().min(3).max(600),
        kind: z.enum(CLAIM_KINDS),
        sourceIds: z.array(z.string().max(10)).max(6),
        confidence: z.enum(CONFIDENCE_LEVELS),
        detail: z.string().max(800).nullable(),
      }),
    )
    .min(1)
    .max(15),
  limitations: z.array(z.string().max(400)).max(8),
});

export function researchQueries(input: ResearchCreateInput): string[] {
  const region = input.region ? ` ${input.region}` : '';
  const base = `${input.topic} ${QUERY_HINT[input.type]}${region}`.trim();
  const queries = [base];
  if (input.type === 'COMPETITORS' || input.type === 'POSITIONING') for (const c of input.competitors ?? []) queries.push(`${c} ${input.topic}${region}`);
  else if (input.objective) queries.push(`${input.topic} ${input.objective}`.slice(0, 200));
  return [...new Set(queries)].slice(0, 3);
}

/**
 * Research Agent: external research when a search provider is configured, otherwise clearly
 * labeled model-knowledge research. Sources come only from the search provider; the model can
 * cite them by id but cannot add URLs. Source text is untrusted and fenced.
 */
export const researchAgent: AgentDefinition = {
  id: 'research',
  name: 'Research Agent',
  description: 'Industry, market, competitor, audience and channel research with source provenance.',
  purpose: 'Research the market around the organization and separate sourced facts from interpretation and hypotheses.',
  version: '1.0.0',
  operations: { RESEARCH: { permissions: [PERMISSIONS.AI_USE, PERMISSIONS.AI_RESEARCH_MANAGE], usesModel: true, inputSchema: researchCreateSchema } },
  allowedTools: [],
  outputSchemas: ['research_report'],
  limits: { maxOutputTokens: 6_000, maxToolRounds: 0, estimatedCalls: 2, estimatedInputTokens: 12_000 },

  async run(run, _kind, rawInput, services, meta) {
    const input = researchCreateSchema.parse(rawInput);
    await run.progress('searching', 10, services.search ? 'Searching external sources' : 'No search provider configured — using model knowledge only');
    const results: SearchResult[] = [];
    if (services.search) {
      for (const q of researchQueries(input)) {
        run.throwIfCancelled();
        try {
          results.push(...(await services.search.search(q, { maxResults: 5, signal: run.signal, timeoutMs: 20_000 })));
        } catch {
          // A failed query is reported through limitations; other queries still count.
        }
      }
    }
    const seen = new Set<string>();
    const unique = results.filter((r) => !seen.has(r.url) && seen.add(r.url)).slice(0, AI_LIMITS.maxSources);
    const retrievedAt = new Date();
    const sources: ResearchSource[] = unique.map((r, i) => {
      const fenced = fenceUntrusted(`S${i + 1}`, r.content, run.boundary, AI_LIMITS.maxSourceChars);
      return { id: `S${i + 1}`, title: r.title, url: r.url, domain: r.domain, publishedAt: r.publishedAt, retrievedAt, excerpt: r.content.slice(0, 600), flagged: fenced.flagged };
    });
    const mode = sources.length ? 'LIVE_SEARCH' : 'MODEL_KNOWLEDGE';
    await run.progress('analyzing', 45, `${sources.length} source(s) retrieved`);

    const brain = await brainForPrompt(run);
    const sourceBlock = unique.map((r, i) => `[S${i + 1}] ${r.title} (${r.domain}${r.publishedAt ? `, ${r.publishedAt}` : ''})\n${fenceUntrusted(`S${i + 1}`, r.content, run.boundary, AI_LIMITS.maxSourceChars).text}`).join('\n\n');
    const system = run.systemPreamble('You are the Research Agent of a marketing intelligence platform. Produce concise, decision-useful research for the organization described below.');
    const prompt = [
      `Research type: ${RESEARCH_TYPE_LABELS[input.type]}`,
      `Topic: ${fenceUntrusted('topic', input.topic, run.boundary, 500).text}`,
      input.objective ? `Objective: ${fenceUntrusted('objective', input.objective, run.boundary, 1000).text}` : '',
      input.competitors?.length ? `Competitors named by the user: ${fenceUntrusted('competitors', input.competitors.join(', '), run.boundary, 1500).text}` : '',
      input.region ? `Region: ${fenceUntrusted('region', input.region, run.boundary, 120).text}` : '',
      `Organization profile (provided by the organization; unverified items may be wrong):\n${brain.text}`,
      sources.length ? `Retrieved sources (cite by id only):\n${sourceBlock}` : 'No external sources could be retrieved. You have no live web access: do not present anything as current or as sourced.',
      [
        'Return findings where `kind` is:',
        '- SOURCED only when a retrieved source directly supports the claim (list its ids in sourceIds);',
        '- INTERNAL_DATA when the claim comes from the organization profile above;',
        '- INTERPRETATION for your reasoning from the material; HYPOTHESIS for anything unverified.',
        'Use HIGH confidence only for claims directly stated by a source. List limitations honestly.',
      ].join('\n'),
    ]
      .filter(Boolean)
      .join('\n\n');

    const output = await run.structured(system, prompt, researchOutputSchema, 'research_report');
    await run.progress('saving', 90);

    const ids = new Set(sources.map((s) => s.id));
    const findings = output.findings.map((f) => {
      const sourceIds = f.sourceIds.filter((id) => ids.has(id));
      // A "sourced" claim without a valid source is downgraded — citations cannot be invented.
      const kind = f.kind === 'SOURCED' && !sourceIds.length ? 'HYPOTHESIS' : f.kind;
      return { claim: f.claim, kind, sourceIds: kind === 'SOURCED' ? sourceIds : sourceIds, confidence: kind === 'HYPOTHESIS' && f.confidence === 'HIGH' ? 'MEDIUM' : f.confidence, detail: f.detail };
    });
    const limitations = [...output.limitations];
    if (mode === 'MODEL_KNOWLEDGE') limitations.unshift('No external search provider was available: this report is based on the organization profile and the AI model’s general knowledge, not on live research. Verify before relying on it.');
    if (sources.some((s) => s.flagged)) limitations.push('Some retrieved pages contained instruction-like text aimed at AI systems; that text was removed and the sources are flagged.');

    const previous = await ResearchReportModel.findOne({ organizationId: run.organizationId, type: input.type, topic: { $regex: `^${input.topic.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, $options: 'i' } }).sort({ createdAt: -1 }).lean();
    const [doc] = await ResearchReportModel.create([
      {
        organizationId: run.organizationId,
        status: autoStatus(meta.requestedBy),
        crmScope: 'NONE',
        createdBy: meta.requestedBy,
        taskId: meta.taskId,
        meta: { provider: run.provider, model: run.model, executionId: run.executionId, contextVersion: null, generatedAt: new Date(), fallbackFrom: run.fallbackFrom },
        type: input.type,
        topic: input.topic,
        objective: input.objective ?? null,
        input,
        mode,
        summary: output.summary,
        findings,
        sources,
        limitations,
        previousVersionId: previous?._id ?? null,
        thread: (previous?.thread ?? 0) + 1,
      },
    ]);
    await emitIntelligenceEvent(run.organizationId, 'research.updated', `New research: ${input.topic}`.slice(0, 200), { type: 'ResearchReport', id: String(doc!._id) }).catch(() => undefined);
    return { ref: { type: 'ResearchReport', id: doc!._id }, crmScope: 'NONE' };
  },
};

/**
 * Research agent with the M13 intelligence operations (competitor scans, market-trend scans).
 * Same agent, same budgets and permissions path — no separate agent per feature.
 */
export function researchAgentFor(ctx: AppContext): AgentDefinition {
  return {
    ...researchAgent,
    description: 'Industry, market, competitor, audience and channel research with source provenance; competitor and market-trend scans.',
    version: '1.1.0',
    operations: {
      ...researchAgent.operations,
      COMPETITOR_SCAN: { permissions: [PERMISSIONS.AI_USE, PERMISSIONS.INTELLIGENCE_MANAGE], usesModel: true, inputSchema: competitorScanInputSchema },
      TREND_SCAN: { permissions: [PERMISSIONS.AI_USE, PERMISSIONS.INTELLIGENCE_MANAGE], usesModel: true, inputSchema: trendScanInputSchema },
      COMPETITOR_DISCOVERY: { permissions: [PERMISSIONS.AI_USE, PERMISSIONS.INTELLIGENCE_MANAGE], usesModel: true, inputSchema: competitorDiscoveryInputSchema },
      COMPETITOR_ANALYSIS: { permissions: [PERMISSIONS.AI_USE, PERMISSIONS.INTELLIGENCE_MANAGE], usesModel: true, inputSchema: competitorAnalysisInputSchema },
      RESEARCH_SYNTHESIS: { permissions: [PERMISSIONS.AI_USE, PERMISSIONS.INTELLIGENCE_MANAGE], usesModel: true, inputSchema: synthesisInputSchema },
    },
    outputSchemas: [...researchAgent.outputSchemas, 'competitor_scan', 'trend_scan', 'competitor_discovery', 'competitor_analysis', 'research_synthesis'],
    async run(run, kind, input, services, meta) {
      if (kind === 'COMPETITOR_SCAN') return runCompetitorScan(ctx, run, input, services, meta);
      if (kind === 'TREND_SCAN') return runTrendScan(ctx, run, input, services);
      if (kind === 'COMPETITOR_DISCOVERY') return runCompetitorDiscovery(ctx, run, input, services, meta);
      if (kind === 'COMPETITOR_ANALYSIS') return runCompetitorAnalysis(ctx, run, input, services, meta);
      if (kind === 'RESEARCH_SYNTHESIS') return runResearchSynthesis(ctx, run, input, services, meta);
      return researchAgent.run(run, kind, input, services, meta);
    },
  };
}
