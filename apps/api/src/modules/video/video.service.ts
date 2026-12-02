import { createHash } from 'node:crypto';
import type { Request } from 'express';
import { Types } from 'mongoose';
import { AUDIT_ACTIONS, DEFAULT_VIDEO_SOP, IVYHUTS_VIDEO_SOP_TEMPLATE, PERMISSIONS } from '@mp/shared';
import type { VideoProjectDto, VideoProjectListItemDto, VideoSopDto } from '@mp/types';
import type { VideoPlanUpdateInput, VideoProjectCreateInput, VideoReviewInput, VideoSopUpdateInput } from '@mp/validators';
import type { AppContext } from '../../app-context';
import { storageFor } from '../settings/runtime';
import { AppError, Errors } from '../../lib/errors';
import { safeFileName } from '../../lib/file-name';
import type { AiModule } from '../ai/ai.routes';
import { StrategyModel } from '../ai/models/documents.models';
import { documentAccess, has, type AiActor } from '../ai/runtime/tenant';
import { ContentBriefModel } from '../content-studio/models';
import { UserModel } from '../users/user.model';
import { VideoProjectModel, VideoSopModel, type VideoProject, type VideoRender, type VideoSop } from './models';
import { createProcessRenderer, rendererDir, type RenderOptions, type VideoRenderer } from './renderer';
import { UgcFootageModel } from '../remotion/models';
import { footageFileName, ugcRenderProps } from '../remotion/ugc';
import { blockers, toRenderProps, validatePlan, workflowStatus } from './sop';
import { checkSopDocument, probePdfText, SopDocumentError, validatePdf } from './sop-document';

const P = PERMISSIONS;
const iso = (d: Date | null | undefined) => (d ? new Date(d).toISOString() : null);
const RENDER_TIMEOUT_MS = 15 * 60_000;

let rendererOverride: VideoRenderer | null = null;
/** Test seam: replace the process renderer (real renders are verified separately). */
export function setVideoRenderer(r: VideoRenderer | null) {
  rendererOverride = r;
}

/**
 * Video Production (M13): organization SOPs, research-led plans (content agent VIDEO_PLAN),
 * deterministic SOP QA, Remotion renders in an isolated process with output inspection, and
 * human review. Videos are never approved or published automatically.
 */
export class VideoService {
  /** Told after a review decision on a video. A listener that fails never undoes the decision. */
  static readonly statusListeners: Array<(actor: AiActor, project: VideoProject) => Promise<void>> = [];
  readonly pending = new Set<Promise<void>>();
  constructor(
    private readonly ctx: AppContext,
    private readonly ai: AiModule,
  ) {}

  private renderer(): VideoRenderer | null {
    if (rendererOverride) return rendererOverride;
    const dir = rendererDir(this.ctx.config.media.videoRendererDir);
    return dir ? createProcessRenderer(dir) : null;
  }

  renderingCapability(actor: AiActor) {
    if (!has(actor.tenant, P.MEDIA_GENERATE)) return { available: false, reason: 'Your role cannot render videos.' };
    if (!this.ctx.config.media.videoRenderEnabled) return { available: false, reason: 'Video rendering is disabled on this server (VIDEO_RENDER_ENABLED). It needs a machine that can run headless Chrome.' };
    if (!this.renderer()) return { available: false, reason: 'The video renderer (apps/video) was not found. Set VIDEO_RENDERER_DIR.' };
    return { available: true, reason: null };
  }

  // ── SOPs ───────────────────────────────────────────────────────────────

  private sopDto(s: VideoSop): VideoSopDto {
    return { id: String(s._id), name: s.name, isDefault: s.isDefault, format: s.format, durationRange: s.durationRange, structure: s.structure, rules: s.rules, bannedElements: s.bannedElements, captionMaxCharsPerLine: s.captionMaxCharsPerLine, safeArea: s.safeArea, brand: s.brand, sourceNote: s.sourceNote, policy: s.policy ?? null, document: s.document ? { fileName: s.document.fileName, sha256: s.document.sha256, sizeBytes: s.document.sizeBytes, uploadedAt: new Date(s.document.uploadedAt).toISOString(), contentCheck: s.document.contentCheck, contentCheckNote: s.document.contentCheckNote } : null, version: s.version };
  }

  async sops(actor: AiActor) {
    const rows = await VideoSopModel.find({ organizationId: actor.tenant.organizationId }).sort({ isDefault: -1, name: 1 }).lean<VideoSop[]>();
    return rows.map((s) => this.sopDto(s));
  }

  /** Creates an SOP from a template for THIS organization (IVYHUTS rules are never applied globally). */
  async createSop(req: Request, actor: AiActor, template: 'DEFAULT' | 'IVYHUTS', brandName: string) {
    if (!has(actor.tenant, P.CONTENT_SETTINGS_MANAGE)) throw Errors.forbidden('You cannot manage video SOPs');
    const org = actor.tenant.organizationId;
    const t = template === 'IVYHUTS' ? IVYHUTS_VIDEO_SOP_TEMPLATE : { ...DEFAULT_VIDEO_SOP, sourceNote: null, policy: null };
    const isDefault = !(await VideoSopModel.exists({ organizationId: org }));
    try {
      const [s] = await VideoSopModel.create([{ organizationId: org, ...t, isDefault, brand: template === 'IVYHUTS' ? { name: brandName, primary: '#17345B', secondary: '#D8AF56', text: '#172C49', background: '#FFF1D2', fontFamily: 'Arial, Helvetica, sans-serif' } : { name: brandName, primary: '#1f6feb', secondary: '#93c5fd', text: '#0f172a', background: '#f8fafc', fontFamily: 'Arial, Helvetica, sans-serif' }, createdBy: actor.userId! }]);
      await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.VIDEO_PROJECT, resourceType: 'VideoSop', resourceId: s!._id, metadata: { template } });
      return this.sopDto(s!.toObject());
    } catch (error) {
      if ((error as { code?: number }).code === 11000) throw Errors.conflict('An SOP with this name already exists.');
      throw error;
    }
  }

  async updateSop(req: Request, actor: AiActor, id: string, input: VideoSopUpdateInput) {
    if (!has(actor.tenant, P.CONTENT_SETTINGS_MANAGE)) throw Errors.forbidden('You cannot manage video SOPs');
    const org = actor.tenant.organizationId;
    const { version, ...fields } = input;
    if (fields.isDefault) await VideoSopModel.updateMany({ organizationId: org }, { $set: { isDefault: false } });
    const s = await VideoSopModel.findOneAndUpdate({ _id: new Types.ObjectId(id), organizationId: org, version }, { $set: Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined)), $inc: { version: 1 } }, { returnDocument: 'after' }).lean<VideoSop>();
    if (!s) throw Errors.conflict('The SOP changed or does not exist. Reload and try again.');
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.VIDEO_PROJECT, resourceType: 'VideoSop', resourceId: s._id, metadata: { fields: Object.keys(fields) } });
    return this.sopDto(s);
  }

  /**
   * Stores the SOP's source document (for example the PDF) unchanged, with its checksum, and checks
   * whether its text matches the SOP. The structured rules remain the enforceable form; the file is
   * the record of what they were written from.
   */
  async attachSopDocument(req: Request, actor: AiActor, id: string, fileName: string, data: Buffer) {
    if (!has(actor.tenant, P.CONTENT_SETTINGS_MANAGE)) throw Errors.forbidden('You cannot manage video SOPs');
    const org = actor.tenant.organizationId;
    const sop = await VideoSopModel.findOne({ _id: new Types.ObjectId(id), organizationId: org }).lean<VideoSop>();
    if (!sop) throw Errors.notFound('SOP');
    try {
      validatePdf(data);
    } catch (e) {
      if (e instanceof SopDocumentError) throw new AppError(422, 'VALIDATION_ERROR', e.message);
      throw e;
    }
    const sha256 = createHash('sha256').update(data).digest('hex');
    const check = checkSopDocument(probePdfText(data), { tagline: sop.policy?.tagline ?? null, marker: sop.policy ? 'video production sop' : sop.name });
    const safeName = safeFileName(fileName, 'sop.pdf');
    const storageKey = `${String(org)}/sop-documents/${String(sop._id)}-${sha256.slice(0, 12)}.pdf`;
    const storage = await storageFor(this.ctx, org);
    await storage.put(storageKey, data, 'application/pdf');
    const document = { fileName: safeName, sha256, sizeBytes: data.length, storageKey, uploadedAt: new Date(), uploadedBy: actor.userId, contentCheck: check.status, contentCheckNote: check.note };
    const updated = await VideoSopModel.findOneAndUpdate({ _id: sop._id, organizationId: org }, { $set: { document }, $inc: { version: 1 } }, { returnDocument: 'after' }).lean<VideoSop>();
    if (sop.document?.storageKey && sop.document.storageKey !== storageKey) await storage.delete(sop.document.storageKey).catch(() => undefined);
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.SOP_DOCUMENT_UPLOAD, resourceType: 'VideoSop', resourceId: sop._id, metadata: { fileName: safeName, sizeBytes: data.length, sha256, contentCheck: check.status } });
    return this.sopDto(updated!);
  }

  async sopDocument(actor: AiActor, id: string) {
    if (!Types.ObjectId.isValid(id)) throw Errors.notFound('SOP');
    const sop = await VideoSopModel.findOne({ _id: new Types.ObjectId(id), organizationId: actor.tenant.organizationId }).lean<VideoSop>();
    if (!sop?.document) throw Errors.notFound('SOP document');
    const file = await (await storageFor(this.ctx, actor.tenant.organizationId)).get(sop.document.storageKey);
    if (!file) throw Errors.notFound('SOP document');
    return { file, name: sop.document.fileName };
  }

  // ── Projects ───────────────────────────────────────────────────────────

  async find(actor: AiActor, id: string) {
    if (!Types.ObjectId.isValid(id)) throw Errors.notFound('Video project');
    const p = await VideoProjectModel.findOne({ _id: new Types.ObjectId(id), organizationId: actor.tenant.organizationId }).lean<VideoProject>();
    if (!p) throw Errors.notFound('Video project');
    // Interrupted renders (process restart) settle as failed.
    const last = p.renders.at(-1);
    if (p.status === 'RENDERING' && last && Date.now() - new Date(last.startedAt).getTime() > RENDER_TIMEOUT_MS + 60_000) {
      await VideoProjectModel.updateOne({ _id: p._id, organizationId: p.organizationId, status: 'RENDERING' }, { $set: { status: 'RENDER_FAILED', [`renders.${p.renders.length - 1}.status`]: 'FAILED', [`renders.${p.renders.length - 1}.error`]: 'The render was interrupted.' } });
      return (await VideoProjectModel.findOne({ _id: p._id, organizationId: p.organizationId }).lean<VideoProject>())!;
    }
    return p;
  }

  private isOwner(actor: AiActor, p: VideoProject) {
    return Boolean(actor.userId && p.ownerId.equals(actor.userId));
  }
  private canEdit(actor: AiActor, p: VideoProject) {
    return has(actor.tenant, P.CONTENT_UPDATE) && (this.isOwner(actor, p) || has(actor.tenant, P.CONTENT_MANAGE)) && ['DRAFT', 'PLANNED', 'PLAN_FAILED', 'RENDERED', 'RENDER_FAILED', 'CHANGES_REQUESTED'].includes(p.status);
  }

  async dto(actor: AiActor, p: VideoProject): Promise<VideoProjectDto> {
    const users = await UserModel.find({ _id: { $in: [p.ownerId, ...p.review.map((r) => r.by).filter(Boolean)] } }, { name: 1 }).lean();
    const user = (id: Types.ObjectId | null) => (id ? { id: String(id), name: users.find((u) => u._id.equals(id))?.name ?? 'Former member' } : null);
    const [sop, brief] = await Promise.all([VideoSopModel.findOne({ _id: p.sopId, organizationId: p.organizationId }, { name: 1 }).lean(), p.briefId ? ContentBriefModel.findOne({ _id: p.briefId, organizationId: p.organizationId }, { title: 1 }).lean() : null]);
    const available = await this.ai.orchestrator.availability(actor.tenant.organizationId, 'content', 'VIDEO_PLAN');
    const planning = !has(actor.tenant, P.CONTENT_GENERATE) || !has(actor.tenant, P.MEDIA_GENERATE) ? { available: false, reason: 'Your role cannot plan videos with AI.' } : available.ok ? { available: true, reason: null } : { available: false, reason: available.reason };
    const rendering = this.renderingCapability(actor);
    const edit = this.canEdit(actor, p);
    return {
      id: String(p._id),
      title: p.title,
      topic: p.topic,
      objective: p.objective,
      audience: p.audience,
      status: p.status,
      sop: sop ? { id: String(sop._id), name: sop.name } : null,
      brief: brief ? { id: String(brief._id), title: brief.title } : null,
      strategyId: p.strategyId ? String(p.strategyId) : null,
      plan: p.plan ? { ...p.plan, totalSeconds: p.plan.scenes.reduce((n, s) => n + s.durationSec, 0) } : null,
      evidence: p.evidence.map((e) => ({ ...e, asOf: iso(e.asOf) })),
      qa: p.qa,
      workflow: p.sopSnapshot?.policy && p.plan ? workflowStatus(p, p.sopSnapshot.policy) : p.sopSnapshot?.policy ? workflowStatus(p, p.sopSnapshot.policy) : null,
      qaChecklist: p.sopSnapshot?.policy?.qaChecklist ?? null,
      generation: p.generation ? { taskId: p.generation.taskId ? String(p.generation.taskId) : null, provider: p.generation.provider, model: p.generation.model, generatedAt: iso(p.generation.generatedAt), error: p.generation.error } : null,
      renders: p.renders.map((r: VideoRender, index) => ({ index, status: r.status, startedAt: new Date(r.startedAt).toISOString(), finishedAt: iso(r.finishedAt), fileUrl: r.storageKey ? `/video/projects/${p._id}/renders/${index}/file` : null, meta: r.meta, problems: r.problems, error: r.error })),
      review: p.review.map((r) => ({ action: r.action, note: r.note, by: user(r.by), at: new Date(r.at).toISOString(), checklist: r.checklist })),
      owner: user(p.ownerId),
      version: p.version,
      createdAt: p.createdAt.toISOString(),
      updatedAt: p.updatedAt.toISOString(),
      allowed: {
        plan: edit && planning.available && p.status !== 'PLANNING',
        edit: edit && Boolean(p.plan),
        render: edit && (Boolean(p.plan) || Boolean(p.ugc?.composition)) && rendering.available && !blockers(p.qa).length,
        submit: (this.isOwner(actor, p) || has(actor.tenant, P.CONTENT_MANAGE)) && p.status === 'RENDERED',
        review: has(actor.tenant, P.CONTENT_APPROVE) && p.status === 'IN_REVIEW',
      },
      capabilities: { planning, rendering },
    };
  }

  async list(actor: AiActor): Promise<VideoProjectListItemDto[]> {
    const rows = await VideoProjectModel.find({ organizationId: actor.tenant.organizationId }).sort({ updatedAt: -1 }).limit(100).lean<VideoProject[]>();
    const sops = await VideoSopModel.find({ organizationId: actor.tenant.organizationId }, { name: 1 }).lean();
    return rows.map((p) => ({ id: String(p._id), title: p.title, status: p.status, sopName: sops.find((s) => s._id.equals(p.sopId))?.name ?? null, totalSeconds: p.plan ? p.plan.scenes.reduce((n, s) => n + s.durationSec, 0) : null, blockers: blockers(p.qa).length, hasVideo: p.renders.some((r) => r.status === 'SUCCEEDED'), updatedAt: p.updatedAt.toISOString() }));
  }

  async get(actor: AiActor, id: string) {
    return this.dto(actor, await this.find(actor, id));
  }

  async create(req: Request, actor: AiActor, input: VideoProjectCreateInput) {
    if (!has(actor.tenant, P.CONTENT_CREATE)) throw Errors.forbidden('You cannot create video projects');
    const org = actor.tenant.organizationId;
    const sop = await VideoSopModel.findOne({ _id: new Types.ObjectId(input.sopId), organizationId: org }).lean<VideoSop>();
    if (!sop) throw Errors.badRequest('Unknown SOP');
    if (input.briefId && !(await ContentBriefModel.exists({ organizationId: org, _id: new Types.ObjectId(input.briefId) }))) throw Errors.badRequest('Unknown brief');
    if (input.strategyId && !(await StrategyModel.exists({ organizationId: org, _id: new Types.ObjectId(input.strategyId), ...documentAccess(actor.viewer) }))) throw Errors.badRequest('Unknown strategy');
    const { _id: _i, organizationId: _o, createdBy: _c, createdAt: _ca, updatedAt: _u, isDefault: _d, ...snapshot } = sop;
    const [p] = await VideoProjectModel.create([{ organizationId: org, title: input.title, topic: input.topic, objective: input.objective, audience: input.audience ?? null, sopId: sop._id, sopSnapshot: snapshot, briefId: input.briefId ? new Types.ObjectId(input.briefId) : null, strategyId: input.strategyId ? new Types.ObjectId(input.strategyId) : null, ownerId: actor.userId! }]);
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.VIDEO_PROJECT, resourceType: 'VideoProject', resourceId: p!._id, metadata: { created: true, sop: sop.name } });
    return this.dto(actor, p!.toObject());
  }

  /** Queues the AI plan (research log, script, storyboard, asset inventory) through the orchestrator. */
  async plan(req: Request, actor: AiActor, id: string) {
    const p = await this.find(actor, id);
    if (!this.canEdit(actor, p)) throw Errors.forbidden('You cannot plan this video');
    const a = await this.ai.orchestrator.availability(actor.tenant.organizationId, 'content', 'VIDEO_PLAN');
    if (!a.ok) throw new AppError(409, 'CONFLICT', a.reason ?? 'AI is unavailable.');
    // Refresh the SOP snapshot so the plan follows the current SOP.
    const sop = await VideoSopModel.findOne({ _id: p.sopId, organizationId: p.organizationId }).lean<VideoSop>();
    const { _id: _i, organizationId: _o, createdBy: _c, createdAt: _ca, updatedAt: _u, isDefault: _d, ...snapshot } = sop ?? ({} as VideoSop);
    const claimed = await VideoProjectModel.findOneAndUpdate({ _id: p._id, organizationId: p.organizationId, status: { $ne: 'PLANNING' } }, { $set: { status: 'PLANNING', ...(sop && { sopSnapshot: snapshot }) } }, { returnDocument: 'after' }).lean();
    if (!claimed) throw Errors.conflict('A plan is already being generated.');
    try {
      const task = await this.ai.orchestrator.submit(req, actor, 'VIDEO_PLAN', { projectId: String(p._id) });
      await VideoProjectModel.updateOne({ _id: p._id, organizationId: p.organizationId }, { $set: { generation: { taskId: task._id, provider: null, model: null, generatedAt: null, error: null } } });
      await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.VIDEO_PROJECT, resourceType: 'VideoProject', resourceId: p._id, metadata: { plan: true } });
      return { taskId: String(task._id) };
    } catch (error) {
      await VideoProjectModel.updateOne({ _id: p._id, organizationId: p.organizationId }, { $set: { status: 'PLAN_FAILED', generation: { taskId: null, provider: null, model: null, generatedAt: null, error: error instanceof AppError ? error.message : 'Could not start' } } });
      throw error;
    }
  }

  /** Human edits to scenes; QA is recomputed. */
  async updatePlan(req: Request, actor: AiActor, id: string, input: VideoPlanUpdateInput) {
    const p = await this.find(actor, id);
    if (!this.canEdit(actor, p) || !p.plan) throw Errors.conflict('This plan cannot be edited now.');
    const scenes = p.plan.scenes.map((s) => {
      const e = input.scenes.find((x) => x.id === s.id);
      return e ? { ...s, ...Object.fromEntries(Object.entries(e).filter(([k, v]) => k !== 'id' && v !== undefined)) } : s;
    });
    const assetInventory = p.plan.assetInventory.map((a, i) => {
      const e = input.assets?.find((x) => x.index === i);
      return e ? { ...a, ...(e.status && { status: e.status }), ...(e.license !== undefined && { license: e.license }) } : a;
    });
    const plan = { ...p.plan, assetInventory, scenes, narrationScript: scenes.map((s) => `[${s.section}] ${s.narration}`).join('\n') };
    const qa = validatePlan(plan, p.sopSnapshot!);
    const r = await VideoProjectModel.findOneAndUpdate({ _id: p._id, organizationId: p.organizationId, version: input.version }, { $set: { plan, qa, status: 'PLANNED' }, $inc: { version: 1 } }, { returnDocument: 'after' }).lean<VideoProject>();
    if (!r) throw Errors.conflict('The project changed. Reload and try again.');
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.VIDEO_PROJECT, resourceType: 'VideoProject', resourceId: p._id, metadata: { edited: input.scenes.length } });
    return this.dto(actor, r);
  }

  /** Renders the plan with Remotion (background). Blocked by SOP QA blockers and monthly limits. */
  async render(
    req: Request,
    actor: AiActor,
    id: string,
    opts: {
      /** Runs while the project still reads RENDERING: for writes that must be in place before anyone sees the result. */
      beforeSettled?: (r: { ok: boolean; index: number; meta: VideoRender['meta'] }) => Promise<void>;
      onSettled?: (r: { ok: boolean; index: number }) => Promise<void>;
    } = {},
  ) {
    const p = await this.find(actor, id);
    if (!this.canEdit(actor, p) || (!p.plan && !p.ugc?.composition)) throw Errors.conflict('This video cannot be rendered now.');
    const cap = this.renderingCapability(actor);
    if (!cap.available) throw new AppError(409, 'CONFLICT', cap.reason!);
    const b = blockers(p.qa);
    if (b.length) throw new AppError(409, 'CONFLICT', `Fix the SOP blockers first: ${b.map((x) => x.rule).join('; ')}.`);
    const org = actor.tenant.organizationId;
    const monthStart = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), 1));
    const used = await VideoProjectModel.aggregate<{ n: number }>([{ $match: { organizationId: org } }, { $unwind: '$renders' }, { $match: { 'renders.startedAt': { $gte: monthStart } } }, { $count: 'n' }]);
    if ((used[0]?.n ?? 0) >= this.ctx.config.media.monthlyRenderLimit) throw new AppError(429, 'RATE_LIMITED', `The monthly render limit (${this.ctx.config.media.monthlyRenderLimit}) for this organization is reached.`);
    const index = p.renders.length;
    const record: VideoRender = { status: 'RENDERING', startedAt: new Date(), finishedAt: null, storageKey: null, meta: null, problems: [], error: null, requestedBy: actor.userId! };
    const claimed = await VideoProjectModel.findOneAndUpdate({ _id: p._id, organizationId: org, status: { $ne: 'RENDERING' }, version: p.version }, { $set: { status: 'RENDERING' }, $push: { renders: record }, $inc: { version: 1 } }, { returnDocument: 'after' }).lean();
    if (!claimed) throw Errors.conflict('A render is already running or the project changed.');
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.VIDEO_RENDER, resourceType: 'VideoProject', resourceId: p._id, metadata: { index } });
    let props: Record<string, unknown>;
    const options: RenderOptions = { timeoutMs: RENDER_TIMEOUT_MS };
    const storage = await storageFor(this.ctx, org);
    if (p.ugc?.composition && !p.plan) {
      // UGC: the footage files are read from this organization's storage and handed to the render's private working directory.
      const ids = [...new Set(p.ugc.clips.map((c) => c.footageId))];
      const docs = await UgcFootageModel.find({ organizationId: org, _id: { $in: ids }, archivedAt: null }).lean();
      const byId = new Map(docs.map((d) => [String(d._id), d]));
      const input = ugcRenderProps(p.ugc, p.sopSnapshot!, byId, (assetId) => {
        const asset = assetId ? p.assets.find((x) => x.id === assetId) : null;
        return asset ? `asset:${asset.id}` : null;
      });
      for (const sc of input.props.scenes as Array<{ imageSrc: string | null }>) {
        const id = sc.imageSrc?.startsWith('asset:') ? sc.imageSrc.slice(6) : null;
        const asset = id ? p.assets.find((x) => x.id === id) : null;
        const file = asset ? await storage.get(asset.storageKey) : null;
        sc.imageSrc = asset && file ? `data:${asset.contentType};base64,${Buffer.from(file.data).toString('base64')}` : null;
      }
      options.files = [];
      for (const n of input.needed) {
        const doc = byId.get(n.footageId)!;
        const file = await storage.get(doc.storageKey);
        if (!file) throw new AppError(409, 'CONFLICT', `The footage “${doc.fileName}” could not be read from storage.`);
        options.files.push({ name: footageFileName(doc), data: file.data });
      }
      options.compositionId = 'UgcVideo';
      props = input.props;
    } else {
      props = toRenderProps(p.plan!, p.sopSnapshot!);
      // Scene images are read from this project's own assets (never from a URL) and passed to the composition as data URIs.
      for (const scene of (props as ReturnType<typeof toRenderProps>).scenes) {
        const assetId = p.plan!.scenes.find((x) => x.id === scene.id)?.imageAssetId;
        const asset = assetId ? p.assets.find((x) => x.id === assetId) : null;
        if (asset) {
          const file = await storage.get(asset.storageKey);
          if (file) scene.imageSrc = `data:${asset.contentType};base64,${Buffer.from(file.data).toString('base64')}`;
        }
      }
    }
    const renderer = this.renderer()!;
    const job = (async () => {
      const result = await renderer(props, options);
      let storageKey: string | null = null;
      if (result.ok && result.file) {
        storageKey = `${String(org)}/videos/${String(p._id)}-${index}-${Date.now()}.mp4`;
        await (await storageFor(this.ctx, org)).put(storageKey, result.file, 'video/mp4');
      }
      const ok = Boolean(storageKey);
      await opts.beforeSettled?.({ ok, index, meta: result.meta }).catch(() => undefined);
      await VideoProjectModel.updateOne(
        { _id: p._id, organizationId: org, status: { $nin: ['IN_REVIEW', 'APPROVED'] } },
        { $set: { status: ok ? 'RENDERED' : 'RENDER_FAILED', [`renders.${index}.status`]: ok ? 'SUCCEEDED' : 'FAILED', [`renders.${index}.finishedAt`]: new Date(), [`renders.${index}.storageKey`]: storageKey, [`renders.${index}.meta`]: result.meta, [`renders.${index}.problems`]: result.problems, [`renders.${index}.error`]: ok ? null : (result.error ?? (result.problems.join(' ') || 'The rendered file did not match the plan.')) }, $inc: { version: 1 } },
      );
      await opts.onSettled?.({ ok, index }).catch(() => undefined);
    })().catch(async (error: unknown) => {
      await VideoProjectModel.updateOne({ _id: p._id, organizationId: org, status: { $nin: ['IN_REVIEW', 'APPROVED'] } }, { $set: { status: 'RENDER_FAILED', [`renders.${index}.status`]: 'FAILED', [`renders.${index}.error`]: error instanceof Error ? error.message.slice(0, 300) : 'Render failed' } }).catch(() => undefined);
      await opts.onSettled?.({ ok: false, index }).catch(() => undefined);
    });
    this.pending.add(job);
    void job.finally(() => this.pending.delete(job));
    return this.dto(actor, (await this.find(actor, id)));
  }

  async renderFile(actor: AiActor, id: string, index: number) {
    const p = await this.find(actor, id);
    const r = p.renders[index];
    if (!r?.storageKey) throw Errors.notFound('Rendered video');
    const file = await (await storageFor(this.ctx, actor.tenant.organizationId)).get(r.storageKey);
    if (!file) throw Errors.notFound('Rendered video');
    return file;
  }

  /** Human review. Approval needs content:approve and the reviewer's QA checklist; it never publishes. */
  async review(req: Request, actor: AiActor, id: string, input: VideoReviewInput) {
    const p = await this.find(actor, id);
    const transitions = { submit: { from: ['RENDERED'], to: 'IN_REVIEW' }, approve: { from: ['IN_REVIEW'], to: 'APPROVED' }, request_changes: { from: ['IN_REVIEW'], to: 'CHANGES_REQUESTED' } } as const;
    const t = transitions[input.action];
    if (input.action === 'submit' && !(this.isOwner(actor, p) || has(actor.tenant, P.CONTENT_MANAGE))) throw Errors.forbidden('Only the owner can submit this video');
    if (input.action !== 'submit' && !has(actor.tenant, P.CONTENT_APPROVE)) throw Errors.forbidden('You cannot review videos');
    if (!(t.from as readonly string[]).includes(p.status)) throw Errors.conflict(`This video is ${p.status.toLowerCase().replace('_', ' ')}.`);
    if (input.action === 'request_changes' && !input.note) throw Errors.badRequest('Explain what should change.');
    const required = p.sopSnapshot?.policy?.qaChecklist.flatMap((g) => g.items) ?? null;
    if (input.action === 'approve' && required) {
      const missing = required.filter((i) => !input.checklist.includes(i));
      if (missing.length) throw Errors.badRequest(`Confirm every item of the SOP's QA checklist (${missing.length} not confirmed).`);
      if (!p.renders.some((r) => r.status === 'SUCCEEDED')) throw Errors.badRequest('There is no rendered video to approve.');
    }
    if (input.action === 'approve' && input.checklist.length < 3) throw Errors.badRequest('Confirm the QA checklist (watched in full, facts and sources checked, brand and captions checked).');
    const entry = { action: input.action, note: input.note ?? null, by: actor.userId, at: new Date(), checklist: input.checklist };
    const r = await VideoProjectModel.findOneAndUpdate({ _id: p._id, organizationId: p.organizationId, version: input.version, status: p.status }, { $set: { status: t.to }, $push: { review: entry }, $inc: { version: 1 } }, { returnDocument: 'after' }).lean<VideoProject>();
    if (!r) throw Errors.conflict('The project changed. Reload and try again.');
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.VIDEO_PROJECT, resourceType: 'VideoProject', resourceId: p._id, metadata: { review: input.action } });
    for (const l of VideoService.statusListeners) {
      await l(actor, r).catch((err) => this.ctx.logger.warn({ err: { message: (err as Error).message }, projectId: id }, 'A video status listener failed'));
    }
    return this.dto(actor, r);
  }

  /** Production package: script, storyboard, research log, asset inventory, render instructions and QA. */
  async productionPackage(actor: AiActor, id: string) {
    const p = await this.find(actor, id);
    if (!p.plan) throw Errors.conflict('There is no plan yet.');
    return { title: p.title, objective: p.objective, audience: p.audience, sop: p.sopSnapshot?.name ?? null, concept: p.plan.concept, productConnection: p.plan.productConnection, researchLog: p.plan.researchLog, storyboard: p.plan.scenes, narrationScript: p.plan.narrationScript, assetInventory: p.plan.assetInventory, renderInstructions: p.plan.renderInstructions, qa: p.qa, renders: p.renders.map((r) => ({ status: r.status, meta: r.meta, problems: r.problems })), review: p.review, sources: p.evidence.map((e) => ({ id: e.id, label: e.label, url: e.url })) , policy: p.sopSnapshot?.policy ? { basedOn: p.sopSnapshot.policy.basedOn, platform: p.sopSnapshot.policy.platform, tagline: p.sopSnapshot.policy.tagline, palette: p.sopSnapshot.policy.palette, deliverables: p.sopSnapshot.policy.deliverables } : null, workflow: p.sopSnapshot?.policy ? workflowStatus(p, p.sopSnapshot.policy) : null, renderProps: toRenderProps(p.plan, p.sopSnapshot!), limitations: ['Voice-over, music and final audio synchronization are done by your team; the platform does not generate audio.', 'Footage, maps and interface captures must be supplied and licensed by you; scenes describe what to show.', 'Automated SOP checks cover structure, wording, claims, labels and metadata. A person must watch the final video and confirm the SOP checklist.'] };
  }
}
