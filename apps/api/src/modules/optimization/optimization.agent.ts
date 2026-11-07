import { Types } from 'mongoose';
import { z } from 'zod';
import { CONFIDENCE_LEVELS, fenceUntrusted, PERMISSIONS } from '@mp/shared';
import { optimizationExplainSchema, optimizationRunCreateSchema } from '@mp/validators';
import type { AppContext } from '../../app-context';
import type { AgentDefinition } from '../ai/agents/agent';
import { AiProviderError } from '../ai/providers/types';
import { computeOpportunities } from './engine';
import { OptimizationRunModel, type OptimizationRun } from './models';
import { OptimizationSettingsService } from './settings.service';

export const explanationOutputSchema = z.object({
  summary: z.string().min(10).max(2000),
  items: z
    .array(z.object({ id: z.string().regex(/^O\d{1,3}$/), explanation: z.string().max(1200), hypotheses: z.array(z.string().max(400)).max(4), nextStep: z.string().max(500), confidence: z.enum(CONFIDENCE_LEVELS) }))
    .max(40),
});

/**
 * Optimization Agent (M7).
 * - OPTIMIZATION (deterministic, no provider needed): computes opportunities and proposed changes.
 * - OPTIMIZATION_EXPLAIN (model): adds explanations and hypotheses to an existing run, stored apart
 *   from the measured facts. The model never changes numbers, proposals or campaigns.
 */
export function optimizationAgentFor(ctx: AppContext): AgentDefinition {
  const settings = new OptimizationSettingsService(ctx);
  return {
    id: 'optimization',
    name: 'Optimization Agent',
    description: 'Finds underperforming campaigns, budget opportunities, declines and anomalies, and proposes changes for human approval.',
    purpose: 'Evidence-backed optimization proposals from M3 performance data and M5 CRM outcomes. Proposals never execute without explicit approval.',
    version: '1.0.0',
    operations: {
      OPTIMIZATION: { permissions: [PERMISSIONS.OPTIMIZATION_PROPOSE, PERMISSIONS.CAMPAIGNS_READ], usesModel: false, inputSchema: optimizationRunCreateSchema },
      OPTIMIZATION_EXPLAIN: { permissions: [PERMISSIONS.OPTIMIZATION_PROPOSE, PERMISSIONS.AI_USE], usesModel: true, inputSchema: optimizationExplainSchema },
    },
    allowedTools: [],
    outputSchemas: ['optimization_explanation'],
    limits: { maxOutputTokens: 6_000, maxToolRounds: 0, estimatedCalls: 2, estimatedInputTokens: 10_000 },

    async run(run, kind, rawInput, _services, meta) {
      if (kind === 'OPTIMIZATION') {
        const input = optimizationRunCreateSchema.parse(rawInput);
        await run.progress('computing', 20, 'Computing campaign metrics and CRM outcomes');
        const limits = await settings.limits(run.organizationId);
        const result = await computeOpportunities(ctx, run.actor, { from: input.from, to: input.to }, limits, input.providers);
        await run.progress('saving', 85);
        const _id = new Types.ObjectId();
        await OptimizationRunModel.create([
          {
            _id,
            organizationId: run.organizationId,
            createdBy: meta.requestedBy,
            taskId: meta.taskId,
            range: { from: input.from, to: input.to },
            comparison: result.comparison,
            crmOutcomesIncluded: result.crmOutcomesIncluded,
            notes: result.notes,
            dataQuality: result.dataQuality,
            opportunities: result.opportunities,
            dataFreshness: result.dataFreshness,
          },
        ]);
        return { ref: { type: 'OptimizationRun', id: _id }, crmScope: result.crmOutcomesIncluded ? 'ORG' : 'NONE' };
      }

      const input = optimizationExplainSchema.parse(rawInput);
      const doc = await OptimizationRunModel.findOne({ _id: new Types.ObjectId(input.runId), organizationId: run.organizationId }).lean<OptimizationRun>();
      if (!doc) throw new AiProviderError('INVALID_REQUEST', 'The optimization run was not found');
      if (doc.crmOutcomesIncluded && !run.actor.viewer.all) throw new AiProviderError('PERMISSION', 'This run includes organization-wide CRM data');
      if (!doc.opportunities.length) throw new AiProviderError('INVALID_REQUEST', 'This run has no opportunities to explain');
      await run.progress('interpreting', 40, `Explaining ${doc.opportunities.length} opportunit${doc.opportunities.length === 1 ? 'y' : 'ies'}`);
      const block = doc.opportunities
        .map((o) => `${o.id} [${o.kind}] ${o.title}\nFact: ${o.observation}\nMetrics: ${o.metrics.map((m) => `${m.name} ${m.current ?? 'n/a'}${m.previous ? ` (prev ${m.previous})` : ''}`).join('; ')}${o.proposedChange ? `\nProposed for human approval: ${o.proposedChange.summary}` : ''}`)
        .join('\n\n');
      const system = run.systemPreamble('You are the Optimization Agent. Explain computed advertising optimization opportunities for a marketing team.');
      const prompt = [
        `Range ${doc.range.from} to ${doc.range.to}${doc.comparison ? `, compared with ${doc.comparison.from} to ${doc.comparison.to}` : ''}.`,
        `Computed opportunities (facts; never restate or change their numbers):\n${fenceUntrusted('opportunities', block, run.boundary, 24_000).text}`,
        doc.dataQuality.length ? `Data-quality notes:\n${fenceUntrusted('data-quality', doc.dataQuality.join('\n'), run.boundary, 4000).text}` : '',
        [
          'For each opportunity id give: an explanation in plain language; possible causes as hypotheses (never as established facts);',
          'a recommended next step (what to check or decide); and your confidence. Never promise results.',
          'Proposed changes are only proposals: a member must approve them and nothing changes without that approval. Do not say a change was or will be made.',
        ].join(' '),
      ]
        .filter(Boolean)
        .join('\n\n');
      const out = await run.structured(system, prompt, explanationOutputSchema, 'optimization_explanation');
      const byId = new Map(out.items.map((i) => [i.id, i]));
      const opportunities = doc.opportunities.map((o) => {
        const i = byId.get(o.id);
        return { ...o, ai: i ? { explanation: i.explanation, hypotheses: i.hypotheses, nextStep: i.nextStep, confidence: i.confidence } : o.ai };
      });
      await OptimizationRunModel.updateOne(
        { _id: doc._id, organizationId: run.organizationId },
        { $set: { opportunities, explanation: { summary: out.summary, provider: run.provider, model: run.model, executionId: run.executionId, generatedAt: new Date(), fallbackFrom: run.fallbackFrom } } },
      );
      return { ref: { type: 'OptimizationRun', id: doc._id }, crmScope: doc.crmOutcomesIncluded ? 'ORG' : 'NONE' };
    },
  };
}
