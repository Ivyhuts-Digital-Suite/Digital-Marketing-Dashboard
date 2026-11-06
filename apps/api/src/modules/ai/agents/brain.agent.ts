import type { Types } from 'mongoose';
import { z } from 'zod';
import { CONFIDENCE_LEVELS, fenceUntrusted, PERMISSIONS } from '@mp/shared';
import { brainSuggestSchema } from '@mp/validators';
import { evidenceFromContext } from '../context/context.service';
import { AdAccountModel } from '../../integrations/models/ad-account.model';
import { BrainItemModel, BrainProfileModel } from '../models/brain.models';
import { brainForPrompt, type AgentDefinition } from './agent';

export const brainSuggestionSchema = z.object({
  suggestions: z
    .array(
      z.object({
        kind: z.enum(['CHANNEL', 'SEGMENT', 'PRIORITY', 'OBJECTIVE', 'PAIN_POINT', 'MARKET']),
        title: z.string().min(3).max(200),
        rationale: z.string().max(600),
        evidenceIds: z.array(z.string().max(10)).max(6),
        confidence: z.enum(CONFIDENCE_LEVELS),
      }),
    )
    .max(8),
});

/** Imported facts from connected platforms (no AI): name and advertising channels. */
async function importPlatformFacts(organizationId: Types.ObjectId, organizationName: string) {
  const now = new Date();
  await BrainProfileModel.updateOne({ organizationId }, { $setOnInsert: { organizationId } }, { upsert: true });
  await BrainProfileModel.updateOne(
    { organizationId, 'fields.businessName': { $exists: false } },
    { $set: { 'fields.businessName': { value: organizationName, origin: 'IMPORTED', verification: 'UNVERIFIED', sourceLabel: 'Organization name', sourceUrl: null, sourceId: null, updatedBy: null, updatedAt: now, verifiedBy: null, verifiedAt: null } } },
  );
  const providers = await AdAccountModel.distinct('provider', { organizationId, archivedAt: null });
  for (const provider of providers as string[]) {
    const title = provider === 'GOOGLE_ADS' ? 'Google Ads' : 'Meta Ads (Facebook / Instagram)';
    await BrainItemModel.updateOne(
      { organizationId, kind: 'CHANNEL', title },
      { $setOnInsert: { organizationId, kind: 'CHANNEL', title, description: 'Connected advertising account.', attributes: {}, origin: 'IMPORTED', verification: 'VERIFIED', sourceLabel: `Connected ${title} account`, sourceUrl: null, sourceId: null, updatedBy: null, verifiedBy: null, verifiedAt: now, createdBy: null, version: 0, archivedAt: null } },
      { upsert: true },
    );
  }
}

/**
 * Marketing Brain agent. REFRESH is deterministic (versioned context snapshot + imported
 * platform facts); SUGGEST proposes hypotheses from the data, stored as unverified AI
 * hypotheses that a member must verify — they never become business facts on their own.
 */
export const brainAgent: AgentDefinition = {
  id: 'brain',
  name: 'Marketing Brain',
  description: 'Builds and refreshes organization intelligence; proposes unverified hypotheses from your data.',
  purpose: 'Maintain the shared, provenance-tracked context every agent uses.',
  version: '1.0.0',
  operations: {
    BRAIN_REFRESH: { permissions: [PERMISSIONS.AI_USE], usesModel: false, inputSchema: z.object({ force: z.boolean().optional() }).strict() },
    BRAIN_SUGGEST: { permissions: [PERMISSIONS.AI_USE, PERMISSIONS.AI_MANAGE], usesModel: true, inputSchema: brainSuggestSchema },
  },
  allowedTools: [],
  outputSchemas: ['brain_suggestions'],
  limits: { maxOutputTokens: 3_000, maxToolRounds: 0, estimatedCalls: 2, estimatedInputTokens: 8_000 },

  async run(run, kind, rawInput, services) {
    const org = run.organizationId;
    if (kind === 'BRAIN_REFRESH') {
      const input = z.object({ force: z.boolean().optional() }).strict().parse(rawInput ?? {});
      await run.progress('importing', 20, 'Importing platform facts');
      await importPlatformFacts(org, run.actor.tenant.organization.name);
      await run.progress('building', 50, 'Building performance intelligence');
      const { snapshot, changed } = await services.context.refreshSnapshot(org, { force: input.force ?? false });
      const profile = await BrainProfileModel.findOneAndUpdate(
        { organizationId: org },
        { $setOnInsert: { organizationId: org }, $set: { 'refresh.status': 'SUCCEEDED', 'refresh.lastRefreshedAt': new Date(), 'refresh.lastError': null } },
        { upsert: true, returnDocument: 'after', projection: { _id: 1 } },
      ).lean();
      await run.progress('done', 100, changed ? `Context version ${snapshot.version}` : `No source changes since version ${snapshot.version}`);
      return { ref: { type: 'BrainProfile', id: profile!._id }, crmScope: 'NONE' };
    }

    const input = brainSuggestSchema.parse(rawInput ?? {});
    await run.progress('context', 20, 'Reading your data');
    // Suggestions are visible to every member with ai:read, so they use only advertising and
    // lead-source aggregates — never deal or revenue figures.
    const context = await services.context.forActor(run.actor);
    const evidence = evidenceFromContext({ ...context, sales: null });
    const brain = await brainForPrompt(run);
    const system = run.systemPreamble('You are the Marketing Brain assistant. Suggest profile entries the team may want to add, strictly derived from the evidence. They will be stored as unverified hypotheses.');
    const prompt = [
      `Current Marketing Brain:\n${brain.text}`,
      `Evidence:\n${fenceUntrusted('evidence', evidence.map((e) => `${e.id}: ${e.label} = ${e.value}`).join('\n') || 'No data available.', run.boundary, 12_000).text}`,
      input.focus ? `Focus requested: ${fenceUntrusted('focus', input.focus, run.boundary, 300).text}` : '',
      'Suggest at most 8 entries that are not already in the Marketing Brain. Each must cite evidence ids. Do not invent products, markets, competitors or customer facts that the evidence does not show. Do not include numbers in titles.',
    ]
      .filter(Boolean)
      .join('\n\n');
    const out = await run.structured(system, prompt, brainSuggestionSchema, 'brain_suggestions');
    const known = new Set(evidence.map((e) => e.id));
    const now = new Date();
    const docs = out.suggestions
      .map((s) => ({ ...s, evidenceIds: s.evidenceIds.filter((id) => known.has(id)) }))
      .filter((s) => s.evidenceIds.length)
      .map((s) => ({
        organizationId: org,
        kind: s.kind,
        title: s.title,
        description: s.rationale,
        attributes: { confidence: s.confidence, evidence: s.evidenceIds.map((id) => evidence.find((e) => e.id === id)!.label).join('; ').slice(0, 500) },
        origin: 'AI_HYPOTHESIS' as const,
        verification: 'UNVERIFIED' as const,
        sourceLabel: 'Suggested by the Marketing Brain agent',
        sourceUrl: null,
        sourceId: run.executionId,
        updatedBy: null,
        updatedAt: now,
        verifiedBy: null,
        verifiedAt: null,
        createdBy: null,
      }));
    if (docs.length) await BrainItemModel.insertMany(docs);
    await run.progress('done', 100, `${docs.length} suggestion(s) added for review`);
    return { ref: { type: 'BrainProfile', id: (await BrainProfileModel.findOneAndUpdate({ organizationId: org }, { $setOnInsert: { organizationId: org } }, { upsert: true, returnDocument: 'after', projection: { _id: 1 } }).lean())!._id }, crmScope: 'NONE' };
  },
};
