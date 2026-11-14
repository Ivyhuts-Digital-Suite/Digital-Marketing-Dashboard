import { Types } from 'mongoose';
import { z } from 'zod';
import { fenceUntrusted, VIDEO_ASSET_SOURCES, VIDEO_CAMERA_MOVES, VIDEO_CLAIM_STATUSES, VIDEO_LIMITS, VIDEO_SCENE_KINDS, VIDEO_SHOT_TYPES } from '@mp/shared';
import { objectIdSchema } from '@mp/validators';
import type { AppContext } from '../../app-context';
import type { AgentOutput } from '../ai/agents/agent';
import { AiProviderError } from '../ai/providers/types';
import type { AgentRun } from '../ai/runtime/agent-run';
import { ContentContextBuilder, toStoredSources } from '../content-studio/context';
import { ContentBriefModel } from '../content-studio/models';
import { VideoProjectModel, type PlanScene, type VideoPlan, type VideoProject } from './models';
import { validatePlan } from './sop';

export const videoPlanInputSchema = z.object({ projectId: objectIdSchema }).strict();

export const videoPlanOutputSchema = z.object({
  concept: z.string().max(1500),
  productConnection: z.string().max(800),
  researchLog: z.array(z.object({ fact: z.string().max(500), sourceIds: z.array(z.string().max(100)).max(5), status: z.enum(VIDEO_CLAIM_STATUSES), qualification: z.string().max(400), plannedUse: z.string().max(300) })).max(12),
  scenes: z
    .array(
      z.object({
        section: z.string().max(60),
        kind: z.enum(VIDEO_SCENE_KINDS),
        durationSec: z.number(),
        heading: z.string().max(120),
        body: z.string().max(400),
        items: z.array(z.string().max(160)).max(6),
        data: z.array(z.object({ label: z.string().max(60), value: z.number() })).max(6),
        caption: z.string().max(200),
        visual: z.string().max(600),
        narration: z.string().max(600),
        sourceIds: z.array(z.string().max(100)).max(5),
        framing: z.enum(VIDEO_SHOT_TYPES),
        camera: z.enum(VIDEO_CAMERA_MOVES),
        background: z.string().max(300),
        grade: z.string().max(300),
        graphic: z.string().max(300),
        sound: z.string().max(300),
        transition: z.string().max(200),
        claim: z.string().max(500),
      }),
    )
    .max(VIDEO_LIMITS.maxScenes),
  assetInventory: z.array(z.object({ need: z.string().max(300), type: z.string().max(100), source: z.enum(VIDEO_ASSET_SOURCES), license: z.string().max(300) })).max(20),
  renderInstructions: z.array(z.string().max(300)).max(10),
});

/**
 * VIDEO_PLAN (content agent): research-led plan for an SOP-governed vertical video — concept,
 * research log, scripted scenes in the SOP structure, storyboard visuals, narration and an asset
 * inventory. Facts and figures must cite context ids; unsourced ones are removed before QA.
 */
export async function runVideoPlan(ctx: AppContext, run: AgentRun, rawInput: unknown): Promise<AgentOutput> {
  const input = videoPlanInputSchema.parse(rawInput);
  const org = run.organizationId;
  const p = await VideoProjectModel.findOne({ _id: new Types.ObjectId(input.projectId), organizationId: org }).lean<VideoProject>();
  if (!p || !p.sopSnapshot) throw new AiProviderError('INVALID_REQUEST', 'The video project was not found');
  try {
    const sop = p.sopSnapshot;
    const brief = p.briefId ? await ContentBriefModel.findOne({ _id: p.briefId, organizationId: org }).lean() : null;
    await run.progress('context', 15, 'Collecting research and brand context');
    const context = await new ContentContextBuilder(ctx).build(run.actor, {
      type: 'SOCIAL',
      platform: 'INSTAGRAM',
      format: 'REEL_SCRIPT',
      topic: p.topic,
      strategyId: p.strategyId ? String(p.strategyId) : brief?.strategyId ? String(brief.strategyId) : undefined,
      ...(brief && { brief: { title: brief.title, objective: brief.objective, audience: brief.audience, keyMessages: brief.keyMessages, cta: brief.cta, tone: brief.tone, notes: brief.notes } }),
    });
    const system = run.systemPreamble(
      [
        'You are the video producer of a marketing team. You plan short vertical videos that follow the organization’s production SOP exactly.',
        'Use ONLY facts stated in the context items and cite their ids (C1…). Never invent statistics, prices, names, quotes or sources. Figures in FACT, CHART or COST_BREAKDOWN scenes must cite a context id.',
        'Visuals are directions for filming or design — not claims that footage exists.',
      ].join('\n'),
    );
    const policy = sop.policy;
    const policyBlock = policy
      ? [
          `Platform: ${policy.platform}. The hook occupies the first ${policy.hookMaxSeconds} seconds.`,
          policy.tagline ? `The closing end card must contain this exact tagline, word for word: "${policy.tagline}"` : null,
          policy.requireSingleCta ? `End with exactly ONE call to action, for example: ${policy.ctaExamples.join(' / ')}` : null,
          `Source preference: ${policy.sourceHierarchy.join(' > ')}.`,
          'Classify every research-log entry as VERIFIED (sourced fact), ESTIMATE or HYPOTHETICAL (illustrative example). Label hypothetical or illustrative figures as "illustrative" in the scene text. Never present hypothetical prices as market data.',
          `Forbidden claims: ${policy.claimRules.map((r) => r.label).join('; ')}.`,
          policy.approvedLogoOnly ? 'Never design or describe a generated logo: list the official logo as an OFFICIAL asset; if it is missing the end card is text-only and the asset is flagged.' : null,
          `For every scene choose framing (${VIDEO_SHOT_TYPES.join(', ')}) and camera movement (${VIDEO_CAMERA_MOVES.join(', ')}), and fill background, grade, graphic, sound, transition and the claim the shot makes. Give each asset a licence note.`,
        ].filter(Boolean).join('\n')
      : '';
    const prompt = [
      `Video: ${fenceUntrusted('video', `Title: ${p.title}\nTopic: ${p.topic}\nObjective: ${p.objective}${p.audience ? `\nAudience: ${p.audience}` : ''}`, run.boundary, 2000).text}`,
      `SOP "${sop.name}":\n- Structure (in this order, use these exact section names): ${sop.structure.join(' → ')}\n- Total duration: ${sop.durationRange.min}–${sop.durationRange.max} seconds\n- Format: ${sop.format.width}×${sop.format.height}, ${sop.format.fps} FPS\n- Captions: at most ${sop.captionMaxCharsPerLine * 3} characters\n- Never show: ${sop.bannedElements.join(', ') || 'nothing listed'}\n- Rules:\n${sop.rules.map((r) => `  - ${r}`).join('\n')}`,
      policyBlock ? `SOP policy (binding):\n${policyBlock}` : '',
      `Organization context:\n${ContentContextBuilder.promptBlock(context, run.boundary)}`,
      `Scene kinds: ${VIDEO_SCENE_KINDS.join(', ')}. Use CHECKLIST for practical steps, COMPARISON rows as "A | B", COST_BREAKDOWN rows as "Item | Amount", END_CARD for the advertisement. The first scene is the hook (≤ 5 s). Give each scene a short caption, a visual direction and the narration line. State the genuine product capability the video connects to in productConnection.`,
    ].filter(Boolean).join('\n\n');
    await run.progress('writing', 45, 'Writing the script and storyboard');
    const out = await run.structured(system, prompt, videoPlanOutputSchema, 'video_plan');
    const byId = new Map(context.items.map((i) => [i.id, i]));
    const valid = (ids: string[]) => ids.filter((id) => byId.has(id));
    const label = (ids: string[]) => {
      const first = ids.map((id) => byId.get(id)).find(Boolean);
      return first ? `${first.label}${first.url ? ` (${first.url})` : ''}`.slice(0, 200) : null;
    };
    const scenes: PlanScene[] = out.scenes.map((s, i) => {
      const ids = valid(s.sourceIds);
      const figures = s.kind === 'FACT' || s.kind === 'CHART' || s.kind === 'COST_BREAKDOWN';
      // Figures without a source are removed (the scene stays, without the unsupported numbers).
      return { id: `s${i + 1}`, section: s.section, kind: figures && !ids.length ? 'NARRATIVE' : s.kind, durationSec: Math.min(20, Math.max(1, Math.round(s.durationSec * 2) / 2)), heading: s.heading, body: s.body, items: s.kind === 'COST_BREAKDOWN' && !ids.length ? [] : s.items, data: ids.length ? s.data : [], caption: s.caption, visual: s.visual, narration: s.narration, sourceIds: ids, source: label(ids), framing: s.framing, camera: s.camera, background: s.background, grade: s.grade, graphic: s.graphic, sound: s.sound, transition: s.transition, claim: s.claim };
    });
    const accessedAt = new Date().toISOString();
    const researchLog = out.researchLog
      .map((f) => {
        const ids = valid(f.sourceIds);
        const first = ids.map((id) => byId.get(id)).find(Boolean);
        // A claim is only VERIFIED when its source is; the model cannot upgrade unverified evidence.
        const supported = first ? ['VERIFIED_FACT', 'CALCULATION', 'EXTERNAL_RESEARCH', 'APPROVED_PLAN'].includes(String(first.evidence)) : false;
        return { fact: f.fact, sourceIds: ids, source: label(ids), url: first?.url ?? null, publisher: first?.url ? (() => { try { return new URL(first.url!).hostname; } catch { return null; } })() : first ? first.label.slice(0, 120) : null, publishedAt: first?.asOf ? first.asOf.toISOString().slice(0, 10) : null, accessedAt, status: f.status === 'VERIFIED' && !supported ? ('ESTIMATE' as const) : f.status, qualification: f.qualification, plannedUse: f.plannedUse };
      })
      .filter((f) => f.sourceIds.length || f.status === 'HYPOTHETICAL');
    const plan: VideoPlan = {
      concept: out.concept,
      productConnection: out.productConnection,
      researchLog,
      scenes,
      assetInventory: out.assetInventory.map((a) => ({ ...a, status: 'NEEDED' as const })),
      narrationScript: scenes.map((s) => `[${s.section}] ${s.narration}`).join('\n'),
      renderInstructions: [...out.renderInstructions, `Render SopVideo at ${sop.format.width}×${sop.format.height}, ${sop.format.fps} FPS, H.264 MP4.`, 'Voice-over is not generated by the platform: record it from the narration script or add it in editing.'],
    };
    const qa = validatePlan(plan, sop);
    await run.progress('saving', 90);
    await VideoProjectModel.updateOne(
      { _id: p._id, organizationId: org },
      { $set: { plan, qa, evidence: toStoredSources(context.items), status: 'PLANNED', generation: { taskId: p.generation?.taskId ?? null, provider: run.provider, model: run.model, generatedAt: new Date(), error: null } }, $inc: { version: 1 } },
    );
    return { ref: { type: 'VideoProject', id: p._id }, crmScope: context.crmScope === 'ORG' ? 'ORG' : context.crmScope === 'OWN' ? 'OWN' : 'NONE' };
  } catch (error) {
    await VideoProjectModel.updateOne({ _id: p._id, organizationId: org }, { $set: { status: 'PLAN_FAILED', 'generation.error': error instanceof Error ? error.message.slice(0, 300) : 'Planning failed' } });
    throw error;
  }
}
