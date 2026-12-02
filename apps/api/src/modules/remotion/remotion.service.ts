import { createHash } from 'node:crypto';
import type { Request } from 'express';
import { Types } from 'mongoose';
import { AUDIT_ACTIONS, OBJECTIVE_TYPE_DEFS, PERMISSIONS, RESEARCH_TYPE_DEFS, VIDEO_COMPOSITIONS, VIDEO_DESTINATIONS, VIDEO_OBJECTIVE_LIMITS, VIDEO_SCRIPT_ACTION_LABELS, type ResearchKind } from '@mp/shared';
import type { ObjectiveDto } from '@mp/types';
import type { SceneInput, ScriptSectionInput, VideoMeasurementEntryInput, VideoOpportunityListQuery, VideoPublicationInput, VideoPublishPrepInput, VideoScriptAiInput, VideoTargetInput } from '@mp/validators';
import type { AppContext } from '../../app-context';
import { AppError, Errors } from '../../lib/errors';
import { paginationMeta } from '../../lib/http';
import type { AiModule } from '../ai/ai.routes';
import { AiTaskModel } from '../ai/models/runtime.models';
import { startStrategyTask, strategyTaskStatus } from '../objectives/strategy-task';
import { has, type AiActor } from '../ai/runtime/tenant';
import { buildEvidencePack, type EvidencePack } from '../blogs/pack';
import { ContentStudioService } from '../content-studio/content.service';
import { ContentItemModel } from '../content-studio/models';
import { crmViewer } from '../crm/access';
import { attachOpportunityToStep } from '../objectives/attach-opportunity';
import { ObjectiveService, type Actor as ObjectiveActor } from '../objectives/objective.service';
import { ResearchService, type ResearchActor } from '../research/research.service';
import { IntegrationHealthService } from '../settings/integration-health';
import { storageFor } from '../settings/runtime';
import { UserModel } from '../users/user.model';
import { ArtifactApprovals } from '../objectives/artifact-approval';
import { approvedRender, staleRender, videoArtifact } from './artifact';
import { VideoProjectModel, VideoSopModel, type PlanScene, type VideoAsset, type VideoProject, type VideoSop } from '../video/models';
import { validatePlan } from '../video/sop';
import { VideoService } from '../video/video.service';
import { videoStrategyInputSchema, videoSuggestionInputSchema } from './agent';
import { VideoAiSuggestionModel, VideoOpportunityModel, type VideoAiSuggestion, type VideoOpportunity } from './models';
import { VideoOpportunityGenerator } from './opportunities';
import { analyzeScript, buildPlan, evidenceItems, fitDurations, scriptToScenes, timingReport, validateSceneStructure, type EvidenceItem, type StrategyLike } from './script';
import { saveScript } from './script-store';
import { aboutLabel, runInLabel } from '@mp/shared';
import { audienceWhere, subjectWords } from '../objectives/targeting';

const P = PERMISSIONS;
const iso = (d: Date | null | undefined) => (d ? new Date(d).toISOString() : null);
const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const clip = (s: string, n: number) => (s.length <= n ? s : `${s.slice(0, n - 1).trimEnd()}…`);

export type RemotionActor = ResearchActor;
/** What the production step shows before a render (shared by the organic and UGC services). */
export interface ProductionView {
  composition: { id: string; label: string; aspect: string; description: string; sceneKinds: readonly string[] };
  compositions: ReadonlyArray<{ id: string; label: string; aspect: string }>;
  format: { width: number; height: number; fps: number; source: string } | null;
  checks: Array<{ id: string; label: string; ok: boolean; severity: 'BLOCKER' | 'WARNING'; detail: string }>;
  canRender: boolean;
  capability: { available: boolean; reason: string | null };
  renders: unknown[];
  status: string | null;
  monthlyLimit: number;
  notApplied?: string[];
}
type Strategy = StrategyLike & Record<string, unknown>;

function compact(o: VideoOpportunity) {
  return {
    id: String(o._id), title: o.title, topic: o.topic, themeId: o.themeId, country: o.country, city: o.city, university: o.university, runIn: o.runIn ?? [], allListings: o.allListings ?? false, audience: o.audience, segment: o.segment, intake: o.intake, format: o.format, hook: o.hook,
    angle: o.angle, cta: o.cta, creatorType: o.creatorType, message: o.message, rationale: o.rationale, ivyhutsRelevance: o.ivyhutsRelevance, competitorObservations: o.competitorObservations, evidence: o.evidence.slice(0, 6), libraryOverlap: o.libraryOverlap,
    researchSessionIds: o.researchSessionIds, support: o.support, unavailable: o.unavailable.slice(0, 6), generatedAt: iso(o.generatedAt),
  };
}
export function opportunityDto(o: VideoOpportunity) {
  return { ...compact(o), status: o.status, objectiveId: o.objectiveId ? String(o.objectiveId) : null, supportScore: o.supportScore, batchId: o.batchId, target: o.target, evidence: o.evidence };
}

const IMAGE_MAGIC: Array<{ type: string; test: (b: Buffer) => boolean }> = [
  { type: 'image/png', test: (b) => b.length > 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  { type: 'image/jpeg', test: (b) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { type: 'image/webp', test: (b) => b.length > 12 && b.subarray(0, 4).toString('ascii') === 'RIFF' && b.subarray(8, 12).toString('ascii') === 'WEBP' },
];

/**
 * The Remotion video objective (Phase 5). One video is one VideoProject (the existing Video Production record,
 * rendered by the existing Remotion pipeline) linked to the objective by `objectiveLink`, and one Content
 * Library entry (a reel-script ContentItem). The objective adds the market, opportunity, research, strategy,
 * script, scene planning, review bridge, publishing preparation and measurement. Nothing here publishes.
 */
export class RemotionService {
  /** Which objective type this service serves (the UGC service overrides it). */
  // Getters, not fields: the base constructor reads them, and a subclass field would not be set yet.
  protected get objectiveType(): 'REMOTION_VIDEO' | 'UGC_VIDEO' {
    return 'REMOTION_VIDEO';
  }
  protected get opportunityKind(): 'VIDEO' | 'UGC' {
    return 'VIDEO';
  }
  protected get strategyTask(): 'VIDEO_STRATEGY' | 'UGC_STRATEGY' {
    return 'VIDEO_STRATEGY';
  }
  protected get routeBase(): string {
    return this.objectiveType === 'UGC_VIDEO' ? '/ugc' : '/remotion';
  }
  protected act(name: 'OPPORTUNITIES' | 'RESEARCH' | 'STRATEGY') {
    return AUDIT_ACTIONS[`${this.objectiveType === 'UGC_VIDEO' ? 'UGC' : 'REMOTION'}_${name}` as 'REMOTION_RESEARCH'];
  }
  readonly research: ResearchService;
  readonly video: VideoService;
  readonly content: ContentStudioService;
  readonly objectives: ObjectiveService;
  private readonly generator: VideoOpportunityGenerator;
  protected readonly approvals: ArtifactApprovals;

  constructor(protected readonly ctx: AppContext, protected readonly ai: AiModule) {
    this.research = new ResearchService(ctx, ai);
    this.video = new VideoService(ctx, ai);
    this.content = new ContentStudioService(ctx, ai);
    this.objectives = new ObjectiveService(ctx);
    this.generator = new VideoOpportunityGenerator(this.research);
    // Registered once per objective type, bound to that type's service. The approval covers the rendered video only.
    this.approvals = new ArtifactApprovals(this.objectives);
    this.approvals.register({
      type: this.objectiveType, kind: 'VIDEO_RENDER', noun: 'video', minDecisionVersion: 1,
      load: async (actor, objectiveId) => videoArtifact(await this.projectOf(actor.tenant.organizationId, objectiveId)),
      check: (actor, objectiveId) => this.guardApproval(objectiveId, actor),
      decided: (e) => this.onReview(e.objectiveId, e.outcome, e.comment, e.actor),
    });
  }

  // ── Actors and guards ──────────────────────────────────────────────────

  protected aiActor = (a: RemotionActor): AiActor => ({ tenant: a.tenant, viewer: crmViewer(a.tenant, a.userId), userId: a.userId });
  protected objActor = (a: RemotionActor): ObjectiveActor => ({ tenant: a.tenant, userId: a.userId });
  protected assertContent(a: RemotionActor, p: (typeof P)[keyof typeof P]) {
    if (!has(a.tenant, p)) throw Errors.forbidden('You do not have permission for this');
  }
  protected async videoObjective(a: RemotionActor, id: string): Promise<ObjectiveDto> {
    this.assertContent(a, OBJECTIVE_TYPE_DEFS[this.objectiveType].permissions.read);
    const o = await this.objectives.get(this.objActor(a), id);
    if (o.type !== this.objectiveType) throw Errors.notFound('Video objective');
    return o;
  }
  protected out = (o: ObjectiveDto, step: string) => (o.steps.find((s) => s.id === step)?.output ?? {}) as Record<string, unknown>;
  protected strategyOf = (o: ObjectiveDto) => (this.out(o, 'strategy').strategy ?? null) as Strategy | null;
  protected stepDone = (o: ObjectiveDto, step: string) => o.steps.find((s) => s.id === step)?.status === 'COMPLETED';

  /** The video project that belongs to this objective, if one was created. */
  protected async projectOf(org: Types.ObjectId, objectiveId: string): Promise<VideoProject | null> {
    return VideoProjectModel.findOne({ organizationId: org, 'objectiveLink.objectiveId': new Types.ObjectId(objectiveId) }).lean<VideoProject>();
  }
  protected async requireProject(a: RemotionActor, objectiveId: string): Promise<VideoProject> {
    const p = await this.projectOf(a.tenant.organizationId, objectiveId);
    if (!p) throw Errors.conflict('Create the video first: its project is created with the first script or brief.');
    return p;
  }
  protected canEditProject(a: RemotionActor, p: VideoProject) {
    return has(a.tenant, P.CONTENT_UPDATE) && (String(p.ownerId) === String(a.userId) || has(a.tenant, P.CONTENT_MANAGE)) && ['DRAFT', 'PLANNED', 'PLAN_FAILED', 'RENDERED', 'RENDER_FAILED', 'CHANGES_REQUESTED'].includes(p.status);
  }
  protected requireEditable(a: RemotionActor, p: VideoProject) {
    if (!this.canEditProject(a, p)) throw Errors.forbidden('This video cannot be edited now. It may be rendering, in review or approved; reopen it first.');
  }
  protected async evidence(org: Types.ObjectId, objectiveId: string): Promise<{ pack: EvidencePack | null; items: EvidenceItem[] }> {
    const pack = await buildEvidencePack(org, objectiveId, this.objectiveType);
    return { pack, items: pack ? evidenceItems(pack.sources, pack.findings) : [] };
  }
  protected async defaultSop(org: Types.ObjectId): Promise<VideoSop | null> {
    return (await VideoSopModel.findOne({ organizationId: org, isDefault: true }).lean<VideoSop>()) ?? (await VideoSopModel.findOne({ organizationId: org }).sort({ createdAt: 1 }).lean<VideoSop>());
  }

  // ── Opportunities ──────────────────────────────────────────────────────

  async generateOpportunities(req: Request, a: RemotionActor, target: VideoTargetInput) {
    this.assertContent(a, P.CONTENT_CREATE);
    const docs = await this.generator.generate(a.tenant.organizationId, a.userId, target, this.opportunityKind);
    await this.ctx.audit.recordFromRequest(req, { action: this.act('OPPORTUNITIES'), resourceType: 'VideoOpportunity', resourceId: docs[0]?._id ?? new Types.ObjectId(), metadata: { count: docs.length } });
    return { batchId: docs[0]?.batchId ?? null, items: docs.map(opportunityDto) };
  }

  async listOpportunities(a: RemotionActor, q: VideoOpportunityListQuery) {
    this.assertContent(a, OBJECTIVE_TYPE_DEFS[this.objectiveType].permissions.read);
    const org = a.tenant.organizationId;
    const batches = await VideoOpportunityModel.aggregate<{ _id: string; at: Date; n: number; target: VideoOpportunity['target'] }>([{ $match: { organizationId: org } }, { $group: { _id: '$batchId', at: { $max: '$generatedAt' }, n: { $sum: 1 }, target: { $first: '$target' } } }, { $sort: { at: -1 } }, { $limit: 10 }]);
    const batchId = q.batchId ?? batches[0]?._id;
    const filter: Record<string, unknown> = { organizationId: org, ...(batchId && { batchId }) };
    if (q.country) filter.country = { $regex: `^${escapeRegex(q.country)}$`, $options: 'i' };
    if (q.city) filter.city = { $regex: `^${escapeRegex(q.city)}$`, $options: 'i' };
    filter.kind = this.opportunityKind === 'UGC' ? 'UGC' : { $ne: 'UGC' };
    filter.status = q.status ?? { $ne: 'DISMISSED' };
    if (q.support) filter.support = q.support;
    if (q.theme) filter.themeId = q.theme;
    if (q.q) filter.$or = [{ title: { $regex: escapeRegex(q.q), $options: 'i' } }, { topic: { $regex: escapeRegex(q.q), $options: 'i' } }];
    const sort: Record<string, 1 | -1> = q.sort === 'title' ? { title: 1 } : q.sort === 'newest' ? { generatedAt: -1 } : { supportScore: -1, title: 1 };
    const [rows, total] = await Promise.all([VideoOpportunityModel.find(filter).sort(sort).skip((q.page - 1) * q.limit).limit(q.limit).lean<VideoOpportunity[]>(), VideoOpportunityModel.countDocuments(filter)]);
    return { items: rows.map(opportunityDto), meta: { pagination: paginationMeta(q.page, q.limit, total) }, batchId: batchId ?? null, batches: batches.map((b) => ({ id: b._id, generatedAt: iso(b.at)!, count: b.n, target: b.target })) };
  }

  private async opportunity(a: RemotionActor, id: string): Promise<VideoOpportunity> {
    this.assertContent(a, OBJECTIVE_TYPE_DEFS[this.objectiveType].permissions.read);
    const o = await VideoOpportunityModel.findOne({ _id: id, organizationId: a.tenant.organizationId }).lean<VideoOpportunity>();
    if (!o) throw Errors.notFound('Opportunity');
    return o;
  }
  async setOpportunityStatus(a: RemotionActor, id: string, status: VideoOpportunity['status']) {
    const o = await this.opportunity(a, id);
    this.assertContent(a, P.CONTENT_CREATE);
    const u = await VideoOpportunityModel.findOneAndUpdate({ _id: o._id, organizationId: a.tenant.organizationId }, { $set: { status } }, { returnDocument: 'after' }).lean<VideoOpportunity>();
    return opportunityDto(u!);
  }
  async attachOpportunity(req: Request, a: RemotionActor, opportunityId: string, objectiveId: string) {
    const o = await this.opportunity(a, opportunityId);
    const current = await this.videoObjective(a, objectiveId);
    const dto = await attachOpportunityToStep(this.objectives, req, this.objActor(a), current, { target: o.target, output: { opportunity: compact(o), opportunityId: String(o._id), selectedAt: new Date().toISOString() }, label: `Video opportunity: ${o.title}`, note: `${o.rationale}` });
    await VideoOpportunityModel.updateOne({ _id: o._id, organizationId: a.tenant.organizationId }, { $set: { status: 'SAVED', objectiveId: new Types.ObjectId(objectiveId) } });
    return dto;
  }
  async createObjectiveFromOpportunity(req: Request, a: RemotionActor, opportunityId: string) {
    const o = await this.opportunity(a, opportunityId);
    const created = await this.objectives.create(req, this.objActor(a), { type: this.objectiveType, title: o.title, description: o.rationale.slice(0, 400) });
    return this.attachOpportunity(req, a, opportunityId, created.id);
  }
  /** Existing reel scripts and video projects that already cover a topic in a place. */
  async libraryOverlap(a: RemotionActor, q: string, place?: string) {
    this.assertContent(a, P.CONTENT_READ);
    const terms = q.toLowerCase().split(/\s+/).filter((t) => t.length > 2).slice(0, 5);
    const re = (t: string) => ({ $regex: escapeRegex(t), $options: 'i' });
    const org = a.tenant.organizationId;
    const items = await ContentItemModel.find({ organizationId: org, format: 'REEL_SCRIPT', archivedAt: null, ...(terms.length && { $and: terms.map((t) => ({ searchText: { $regex: escapeRegex(t) } })) }), ...(place && { searchText: { $regex: escapeRegex(place.toLowerCase()) } }) }, { title: 1, status: 1 }).limit(6).lean<Array<{ _id: Types.ObjectId; title: string; status: string }>>();
    const projects = await VideoProjectModel.find({ organizationId: org, ...(terms.length && { $and: terms.map((t) => ({ $or: [{ title: re(t) }, { topic: re(t) }] })) }) }, { title: 1, status: 1 }).limit(6).lean<Array<{ _id: Types.ObjectId; title: string; status: string }>>();
    return { items: [...items.map((i) => ({ kind: 'CONTENT' as const, id: String(i._id), title: i.title, status: i.status })), ...projects.map((p) => ({ kind: 'VIDEO' as const, id: String(p._id), title: p.title, status: p.status }))] };
  }

  // ── Research ───────────────────────────────────────────────────────────

  /** The research sessions this kind of video needs (the UGC service adds housing concerns and competitor messaging). */
  protected researchPlan(opp: ReturnType<typeof compact>, place: string, kind: ResearchKind): Array<{ type: ResearchKind; title: string; context: Record<string, unknown> }> {
    return [
      // Research on one place needs a place; an idea about all listings has none.
      ...(opp.allListings ? [] : [{ type: kind, title: `${RESEARCH_TYPE_DEFS[kind].label}: ${place}`, context: { country: opp.country ?? undefined, city: opp.city ?? undefined, university: opp.university ?? undefined, topic: opp.topic } }]),
      { type: 'COMPETITOR_ADS', title: `Competitor video ads: ${opp.topic} (${place})`, context: { topic: `${opp.topic} ${subjectWords(opp)}`.trim(), country: opp.country ?? undefined } },
      { type: 'AUDIENCE', title: `Audience: ${opp.audience}`.slice(0, 160), context: { topic: `${opp.audience} ${runInLabel(opp) || place}`.trim(), ...audienceWhere(opp) } },
    ];
  }

  async startResearch(req: Request, a: RemotionActor, objectiveId: string) {
    const o = await this.videoObjective(a, objectiveId);
    if (!o.allowed.edit) throw Errors.forbidden('You cannot change this objective right now');
    const opp = this.out(o, 'opportunity').opportunity as ReturnType<typeof compact> | undefined;
    if (!opp) throw Errors.conflict('Select an opportunity first.');
    const availability = await this.research.availability(a);
    const place = aboutLabel(opp);
    const kind: ResearchKind = opp.university ? 'UNIVERSITY_MARKET' : opp.city ? 'CITY' : 'COUNTRY';
    const wanted = this.researchPlan(opp, place, kind);
    const existing = await this.research.list(a, { objectiveId, stepId: 'research', page: 1, limit: 50, sort: undefined } as never).catch(() => ({ items: [] as Array<{ title: string }> }));
    const have = new Set(existing.items.map((s) => s.title));
    const started: Array<{ id: string; title: string; type: ResearchKind }> = [];
    const skipped: Array<{ type: ResearchKind; reason: string }> = [];
    for (const w of wanted) {
      if (have.has(w.title)) {
        skipped.push({ type: w.type, reason: 'Already started for this objective.' });
        continue;
      }
      const info = availability.types.find((t) => t.type === w.type);
      if (!info?.willRun.length) {
        const why = availability.capabilities.filter((c) => info?.unavailable.includes(c.capability)).map((c) => c.reason).filter(Boolean)[0];
        skipped.push({ type: w.type, reason: why ?? 'No provider can run this research.' });
        continue;
      }
      const s = await this.research.create(req, a, { type: w.type, title: w.title.slice(0, 160), context: w.context as never, objective: { objectiveId, stepId: 'research' }, synthesize: false } as never);
      started.push({ id: s.id, title: s.title, type: w.type });
    }
    if (started.length) {
      const ids = [...new Set([...(((this.out(o, 'research').researchSessionIds as string[] | undefined) ?? [])), ...started.map((x) => x.id)])].slice(0, 20);
      await this.objectives.recordStepOutput(req, this.objActor(a), objectiveId, 'research', { researchSessionIds: ids }, { type: 'STEP_SAVED', text: `Started ${started.length} research session${started.length === 1 ? '' : 's'}` }).catch(() => undefined);
    }
    await this.ctx.audit.recordFromRequest(req, { action: this.act('RESEARCH'), resourceType: 'ObjectiveInstance', resourceId: new Types.ObjectId(objectiveId), metadata: { started: started.length, skipped: skipped.length } });
    return { started, skipped };
  }

  // ── Strategy ───────────────────────────────────────────────────────────

  async generateStrategy(req: Request, a: RemotionActor, objectiveId: string) {
    const o = await this.videoObjective(a, objectiveId);
    if (!o.allowed.edit) throw Errors.forbidden('You cannot change this objective right now');
    if (!this.out(o, 'opportunity').opportunity) throw Errors.conflict('Select an opportunity first.');
    if (!(await this.defaultSop(a.tenant.organizationId))) throw Errors.conflict('Set up a video production SOP first (Content Studio, Video production).');
    const meta = this.out(o, 'strategy').strategyMeta as { status?: string } | undefined;
    if (meta?.status === 'PENDING') throw Errors.conflict('A strategy is already being generated.');
    const availability = await this.ai.orchestrator.availability(a.tenant.organizationId, 'content', this.strategyTask);
    if (!availability.ok) throw new AppError(409, 'CONFLICT', availability.reason ?? 'No AI provider is available.');
    const task = await startStrategyTask(this.objectives, req, this.objActor(a), objectiveId, this.out(o, 'strategy'), {}, () =>
      this.ai.orchestrator.submit(req, this.aiActor(a), this.strategyTask, videoStrategyInputSchema.parse({ objectiveId, requestId: new Types.ObjectId().toString() })));
    await this.ctx.audit.recordFromRequest(req, { action: this.act('STRATEGY'), resourceType: 'ObjectiveInstance', resourceId: new Types.ObjectId(objectiveId), metadata: { taskId: String(task._id) } });
    return { taskId: String(task._id) };
  }

  async strategyStatus(a: RemotionActor, objectiveId: string) {
    const o = await this.videoObjective(a, objectiveId);
    return strategyTaskStatus(this.objectives, this.objActor(a), o, this.strategyTask);
  }

  // ── The video project ──────────────────────────────────────────────────

  /** Creates (once) the video project for this objective, its Content Library entry and its deliverables. */
  private async ensureProject(req: Request, a: RemotionActor, o: ObjectiveDto): Promise<VideoProject> {
    const org = a.tenant.organizationId;
    const existing = await this.projectOf(org, o.id);
    if (existing) {
      // A creation that stopped part way is completed here rather than left without its deliverable or library entry.
      if (o.allowed.edit && has(a.tenant, P.CONTENT_CREATE)) await this.registerProject(req, a, o, existing);
      return existing;
    }
    this.assertContent(a, P.CONTENT_CREATE);
    if (!o.allowed.edit) throw Errors.forbidden('You cannot change this objective right now');
    const opp = this.out(o, 'opportunity').opportunity as ReturnType<typeof compact> | undefined;
    const strategy = this.strategyOf(o);
    if (!opp) throw Errors.conflict('Select an opportunity first.');
    if (!strategy) throw Errors.conflict('Create the strategy first.');
    const sop = await this.defaultSop(org);
    if (!sop) throw Errors.conflict('Set up a video production SOP first (Content Studio, Video production).');
    const { _id: _i, organizationId: _o, createdBy: _c, createdAt: _ca, updatedAt: _u, isDefault: _d, ...snapshot } = sop;
    let project: VideoProject;
    try {
      const [created] = await VideoProjectModel.create([{ organizationId: org, title: o.title.slice(0, 200), topic: opp.title.slice(0, 500), objective: String(strategy.marketingObjective ?? opp.rationale).slice(0, 500), audience: opp.audience.slice(0, 500), sopId: sop._id, sopSnapshot: snapshot, status: 'DRAFT', ownerId: a.userId, objectiveLink: { objectiveId: new Types.ObjectId(o.id), stepId: 'script' }, compositionId: 'SopVideo' }]);
      project = created!.toObject();
    } catch (e) {
      const again = await this.projectOf(org, o.id);
      if (again) return again;
      throw e;
    }
    await this.registerProject(req, a, o, project);
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.VIDEO_PROJECT, resourceType: 'VideoProject', resourceId: project._id, metadata: { created: true, objectiveId: o.id } });
    return (await this.projectOf(org, o.id))!;
  }

  /** The video's deliverable and library entry, each created once. Failures reach the caller. */
  protected async registerProject(req: Request, a: RemotionActor, o: ObjectiveDto, p: VideoProject) {
    if (!o.deliverables.some((d) => d.kind === 'VIDEO_RENDER' && d.ref?.refId === String(p._id))) {
      await this.objectives.addDeliverable(req, this.objActor(a), o.id, { kind: 'VIDEO_RENDER', title: o.title.slice(0, 200), stepId: 'production', model: 'VideoProject', refId: String(p._id) } as never);
    }
    await this.ensureLibraryItem(req, a, p, o.title);
  }

  /** One reel-script Content Library entry per video, created once and linked both ways. */
  protected async ensureLibraryItem(req: Request, a: RemotionActor, p: VideoProject, title: string) {
    if (p.libraryItemId) return;
    const doc = await this.content.createManual(req, this.aiActor(a), { type: 'SOCIAL', platform: 'INSTAGRAM', format: 'REEL_SCRIPT', purpose: 'EDUCATIONAL', title: title.slice(0, 200), tags: ['video'], language: 'en', objective: p.objective.slice(0, 500), audience: (p.audience ?? '').slice(0, 500) } as never);
    const id = (doc as { _id: Types.ObjectId })._id;
    await ContentItemModel.updateOne({ _id: id, organizationId: a.tenant.organizationId }, { $set: { objectiveLink: { objectiveId: p.objectiveLink!.objectiveId, stepId: 'production' } } });
    await VideoProjectModel.updateOne({ _id: p._id, organizationId: p.organizationId }, { $set: { libraryItemId: id } });
  }

  /** Mirrors the script, caption and status onto the video's Content Library entry. */
  protected async syncLibrary(p: VideoProject) {
    if (!p.libraryItemId) return;
    const org = p.organizationId;
    const fresh = (await VideoProjectModel.findOne({ _id: p._id, organizationId: org }).lean<VideoProject>()) ?? p;
    const scenes = fresh.plan?.scenes ?? [];
    const status = fresh.publications.length ? 'PUBLISHED' : fresh.status === 'IN_REVIEW' ? 'PENDING_REVIEW' : fresh.status === 'APPROVED' ? 'APPROVED' : fresh.status === 'CHANGES_REQUESTED' ? 'CHANGES_REQUESTED' : 'DRAFT';
    const prep = fresh.publicationPrep;
    const body = {
      hook: clip(fresh.script?.sections[0]?.voiceover ?? '', 500), caption: prep?.caption || fresh.script?.caption || '', cta: clip(prep?.cta ?? '', 300), hashtags: (prep?.hashtags ?? []).map((h) => (h.startsWith('#') ? h : `#${h}`)).slice(0, 30), keywords: [],
      slides: [], scenes: (scenes.length ? scenes.map((s) => ({ timing: `${s.durationSec}s`, visual: clip(s.visual, 600), voiceover: clip(s.narration, 600), onScreenText: clip(s.heading, 200) })) : (fresh.script?.sections ?? []).map((s) => ({ timing: `${s.durationSec}s`, visual: '', voiceover: clip(s.voiceover, 600), onScreenText: clip(s.onScreenText, 200) }))).slice(0, 20),
      frames: [], creativeDirection: clip(fresh.plan?.concept ?? '', 3000), imagePrompt: '', rationale: '', postingTime: null, variations: { hooks: [], captions: [], ctas: [] },
    };
    const last = fresh.publications.at(-1);
    await ContentItemModel.updateOne({ _id: fresh.libraryItemId!, organizationId: org }, { $set: { body, status, title: fresh.title, ...(last && { publication: { url: last.url, publishedAt: last.publishedAt, recordedAt: last.recordedAt, method: 'MANUAL_RECORD' } }) }, $inc: { version: 1 } }).catch(() => undefined);
  }

  /** Everything the video workspace needs about this objective's project. */
  async project(a: RemotionActor, objectiveId: string): Promise<{ project: Record<string, unknown> | null }> {
    const o = await this.videoObjective(a, objectiveId);
    const p = await this.projectOf(a.tenant.organizationId, objectiveId);
    if (!p) return { project: null };
    const dto = await this.video.dto(this.aiActor(a), (await this.video.find(this.aiActor(a), String(p._id))) as VideoProject);
    const sop = p.sopSnapshot;
    const strategy = this.strategyOf(o);
    const timing = p.plan && sop ? timingReport(p.plan.scenes, sop, strategy?.durationSec ? Number(strategy.durationSec) : null) : null;
    return {
      project: {
        ...dto,
        compositionId: p.compositionId, libraryItemId: p.libraryItemId ? String(p.libraryItemId) : null, objectiveId,
        assets: p.assets.map((x) => ({ id: x.id, fileName: x.fileName, contentType: x.contentType, sizeBytes: x.sizeBytes, source: x.source, license: x.license, uploadedAt: iso(x.uploadedAt), fileUrl: `${this.routeBase}/${objectiveId}/assets/${x.id}/file` })),
        timing,
        format: sop ? { width: sop.format.width, height: sop.format.height, fps: sop.format.fps, aspect: sop.format.width * 16 === sop.format.height * 9 ? '9:16' : `${sop.format.width}:${sop.format.height}`, brand: sop.brand, safeArea: sop.safeArea } : null,
        scriptVersion: p.script?.version ?? 0,
        qaConfirmed: p.qaConfirmed,
        editable: this.canEditProject(a, p),
      },
    };
  }

  // ── Script ─────────────────────────────────────────────────────────────

  async script(a: RemotionActor, objectiveId: string) {
    const o = await this.videoObjective(a, objectiveId);
    const p = await this.projectOf(a.tenant.organizationId, objectiveId);
    const { items } = await this.evidence(a.tenant.organizationId, objectiveId);
    if (!p?.script) return { script: null, analysis: null, evidence: items.map((e) => ({ id: e.id, kind: e.kind, label: e.label, url: e.url, findingKind: e.findingKind })), versions: [], editable: o.allowed.edit && has(a.tenant, P.CONTENT_CREATE) };
    const strategy = this.strategyOf(o);
    const analysis = analyzeScript(p.script.sections, p.sopSnapshot!, items, JSON.stringify(strategy ?? {}));
    return {
      script: { version: p.script.version, sections: p.script.sections, caption: p.script.caption, source: p.script.source, updatedAt: iso(p.script.updatedAt) },
      analysis,
      evidence: items.map((e) => ({ id: e.id, kind: e.kind, label: e.label, url: e.url, findingKind: e.findingKind })),
      versions: p.script.versions.map((v) => ({ number: v.number, at: iso(v.at), reason: v.reason, sections: v.sections })).reverse(),
      editable: this.canEditProject(a, p),
    };
  }

  /** Records the script on the objective's step; a completed step is changed through the engine so later steps are flagged. */
  private async recordScript(req: Request | null, a: RemotionActor, o: ObjectiveDto, p: VideoProject, version: number, sectionsCount: number, source: string) {
    const output = { ...this.out(o, 'script'), script: { projectId: String(p._id), sections: sectionsCount, version, source } };
    if (this.stepDone(o, 'script')) await this.objectives.saveStep(req, this.objActor(a), o.id, 'script', { output });
    else await this.objectives.recordStepOutput(req, this.objActor(a), o.id, 'script', { script: output.script }, { type: 'STEP_SAVED', text: `Saved script version ${version}` });
    // Registered by whichever save first finds it missing, so one failed registration is not permanent.
    if (!o.deliverables.some((d) => d.kind === 'SCRIPT' && d.ref?.refId === String(p._id))) await this.objectives.addDeliverable(req, this.objActor(a), o.id, { kind: 'SCRIPT', title: `Script: ${o.title}`.slice(0, 200), stepId: 'script', model: 'VideoProject', refId: String(p._id) } as never);
  }

  /** Saves a person's edit of the script as a new version. A script change makes an existing scene plan out of date, which is shown, not hidden. */
  async saveScriptSections(req: Request, a: RemotionActor, objectiveId: string, sections: ScriptSectionInput[], version: number) {
    const o = await this.videoObjective(a, objectiveId);
    if (!o.allowed.edit) throw Errors.forbidden('You cannot change this objective right now');
    const p = await this.ensureProject(req, a, o);
    this.requireEditable(a, p);
    if (new Set(sections.map((s) => s.id)).size !== sections.length) throw Errors.badRequest('Section ids must be unique.');
    const saved = await saveScript(a.tenant.organizationId, p._id, { sections, source: p.script?.source === 'ai' ? 'ai-edited' : 'manual', reason: p.script ? 'Edited' : 'Written by hand', by: a.userId, expectVersion: version });
    await this.afterScriptChange(req, a, o, p, saved.version, sections.length, saved.source);
    return this.script(a, objectiveId);
  }

  protected async afterScriptChange(req: Request, a: RemotionActor, o: ObjectiveDto, p: VideoProject, version: number, count: number, source: string) {
    await this.recordScript(req, a, o, p, version, count, source);
    await this.syncLibrary(p);
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.REMOTION_SCRIPT, resourceType: 'VideoProject', resourceId: p._id, metadata: { version, sections: count } });
  }

  /** Starts AI generation of the whole script (saved directly when none exists, otherwise a proposal). */
  async generateScript(req: Request, a: RemotionActor, objectiveId: string, instruction?: string) {
    this.assertContent(a, P.CONTENT_GENERATE);
    if (!has(a.tenant, P.AI_USE)) throw Errors.forbidden('Your role cannot use AI');
    const o = await this.videoObjective(a, objectiveId);
    const p = await this.ensureProject(req, a, o);
    this.requireEditable(a, p);
    return this.submitSuggestion(req, a, o, p, { action: 'generate', target: 'script', instruction: instruction ?? null, tone: null, selection: null, original: '', basedOnVersion: p.script?.version ?? 0 }, 'VIDEO_SCRIPT');
  }

  protected async submitSuggestion(req: Request, a: RemotionActor, o: ObjectiveDto, p: VideoProject, f: { action: VideoAiSuggestion['action']; target: string; instruction: string | null; tone: string | null; selection: string | null; original: string; basedOnVersion: number }, kind: 'VIDEO_SCRIPT' | 'VIDEO_SCRIPT_EDIT' | 'VIDEO_SCENE') {
    const pending = await VideoAiSuggestionModel.countDocuments({ organizationId: a.tenant.organizationId, objectiveId: new Types.ObjectId(o.id), status: 'PENDING' });
    if (pending >= 3) throw Errors.conflict('Wait for the earlier AI requests to finish.');
    const availability = await this.ai.orchestrator.availability(a.tenant.organizationId, 'content', kind);
    if (!availability.ok) throw new AppError(409, 'CONFLICT', availability.reason ?? 'No AI provider is available.');
    const sug = await VideoAiSuggestionModel.create({ organizationId: a.tenant.organizationId, objectiveId: new Types.ObjectId(o.id), projectId: p._id, ...f, status: 'PENDING', createdBy: a.userId });
    try {
      const task = await this.ai.orchestrator.submit(req, this.aiActor(a), kind, videoSuggestionInputSchema.parse({ suggestionId: String(sug._id) }));
      await VideoAiSuggestionModel.updateOne({ _id: sug._id, organizationId: a.tenant.organizationId }, { $set: { taskId: task._id } });
    } catch (e) {
      await VideoAiSuggestionModel.deleteOne({ _id: sug._id, organizationId: a.tenant.organizationId });
      throw e;
    }
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.REMOTION_AI_EDIT, resourceType: 'VideoAiSuggestion', resourceId: sug._id, metadata: { action: f.action, target: f.target.startsWith('section:') ? 'section' : f.target.startsWith('scene:') ? 'scene' : f.target, selection: Boolean(f.selection), label: f.action === 'scene' ? 'Regenerate scene' : ((VIDEO_SCRIPT_ACTION_LABELS as Record<string, string>)[f.action] ?? f.action) } });
    return this.suggestionDto(sug.toObject());
  }

  async requestScriptEdit(req: Request, a: RemotionActor, objectiveId: string, input: VideoScriptAiInput) {
    this.assertContent(a, P.CONTENT_GENERATE);
    if (!has(a.tenant, P.AI_USE)) throw Errors.forbidden('Your role cannot use AI');
    const o = await this.videoObjective(a, objectiveId);
    const p = await this.requireProject(a, objectiveId);
    this.requireEditable(a, p);
    if (input.action === 'generate') return this.generateScript(req, a, objectiveId, input.instruction);
    if (!p.script) throw Errors.conflict('There is no script to edit yet.');
    if (input.version !== p.script.version) throw Errors.conflict('The script changed. Reload and try again.');
    const secs = p.script.sections;
    let original = '';
    if (input.target === 'script') original = secs.map((s) => `[${s.section}] ${s.voiceover}`).join('\n');
    else if (input.target === 'hook') original = secs[0]?.voiceover ?? '';
    else if (input.target === 'cta') original = `${secs.at(-1)?.voiceover ?? ''}\n${secs.at(-1)?.onScreenText ?? ''}`;
    else {
      const s = secs.find((x) => x.id === input.target.slice(8));
      if (!s) throw Errors.notFound('Section');
      original = s.voiceover;
    }
    if (input.selection && !original.includes(input.selection.trim().slice(0, 40))) throw Errors.badRequest('The selected text was not found in that part of the script.');
    return this.submitSuggestion(req, a, o, p, { action: input.action, target: input.target, instruction: input.instruction ?? null, tone: input.tone ?? null, selection: input.selection ?? null, original: original.slice(0, 20_000), basedOnVersion: p.script.version }, 'VIDEO_SCRIPT_EDIT');
  }

  /** Applies a creator-brief proposal (UGC objectives only). */
  protected async applyBriefProposal(_req: Request, _a: RemotionActor, _o: ObjectiveDto, _p: VideoProject, _sug: VideoAiSuggestion): Promise<void> {
    throw Errors.badRequest('This objective has no creator brief.');
  }

  private suggestionDto(s: VideoAiSuggestion) {
    return { id: String(s._id), action: s.action, target: s.target, instruction: s.instruction, tone: s.tone, selection: s.selection, original: s.original, basedOnVersion: s.basedOnVersion, status: s.status, result: s.result, error: s.error, createdAt: iso(s.createdAt)! };
  }

  async suggestions(a: RemotionActor, objectiveId: string) {
    await this.videoObjective(a, objectiveId);
    const rows = await VideoAiSuggestionModel.find({ organizationId: a.tenant.organizationId, objectiveId: new Types.ObjectId(objectiveId) }).sort({ createdAt: -1 }).limit(30).lean<VideoAiSuggestion[]>();
    const out: VideoAiSuggestion[] = [];
    for (const s of rows) {
      if (s.status === 'PENDING' && s.taskId) {
        const t = await AiTaskModel.findOne({ _id: s.taskId, organizationId: a.tenant.organizationId }, { status: 1, error: 1 }).lean<{ status: string; error?: { message?: string } | null }>();
        if (t && (t.status === 'FAILED' || t.status === 'CANCELLED')) {
          const error = t.status === 'CANCELLED' ? 'The AI request was cancelled.' : (t.error?.message ?? 'The AI request failed.');
          await VideoAiSuggestionModel.updateOne({ _id: s._id, organizationId: a.tenant.organizationId }, { $set: { status: 'FAILED', error } });
          out.push({ ...s, status: 'FAILED', error });
          continue;
        }
      }
      out.push(s);
    }
    return { items: out.map((s) => this.suggestionDto(s)) };
  }

  /**
   * Applies or dismisses a proposal. Applying is the explicit confirmation: it writes a new script version (the previous
   * one stays in the history) or replaces one scene. A proposal made against an older version is refused.
   */
  async setSuggestionStatus(req: Request, a: RemotionActor, objectiveId: string, id: string, status: 'APPLIED' | 'REJECTED') {
    const o = await this.videoObjective(a, objectiveId);
    const org = a.tenant.organizationId;
    const sug = await VideoAiSuggestionModel.findOne({ _id: id, organizationId: org, objectiveId: new Types.ObjectId(objectiveId), status: 'READY' }).lean<VideoAiSuggestion>();
    if (!sug) throw Errors.conflict('This suggestion is not ready or was already handled.');
    if (status === 'APPLIED') {
      const p = await this.requireProject(a, objectiveId);
      this.requireEditable(a, p);
      if (!o.allowed.edit) throw Errors.forbidden('You cannot change this objective right now');
      const r = sug.result;
      if (!r) throw Errors.conflict('This suggestion has no result.');
      if (sug.action === 'scene') await this.applySceneProposal(req, a, o, p, sug);
      else if (sug.action === 'brief' || sug.action === 'brief_section') await this.applyBriefProposal(req, a, o, p, sug);
      else {
        if (!p.script || sug.basedOnVersion !== p.script.version) throw Errors.conflict('The script changed after this proposal was made. Ask again.');
        let sections = p.script.sections.map((s) => ({ ...s }));
        let caption = p.script.caption;
        if (sug.action === 'generate' && r.sections) {
          sections = r.sections.map((s, i) => ({ id: `sec-${i + 1}`, section: s.section, voiceover: s.voiceover, onScreenText: s.onScreenText, durationSec: s.durationSec, sourceIds: s.sourceIds, note: s.note }));
          caption = r.caption ?? caption;
        } else if (sug.target === 'script') {
          throw Errors.badRequest('Whole-script edits are applied section by section: generate again, or edit a section.');
        } else {
          const idx = sug.target === 'hook' ? 0 : sug.target === 'cta' ? sections.length - 1 : sections.findIndex((s) => s.id === sug.target.slice(8));
          if (idx < 0) throw Errors.notFound('Section');
          const s = sections[idx]!;
          const text = sug.action === 'alt_hooks' ? null : (r.text ?? null);
          if (sug.action === 'alt_hooks') throw Errors.badRequest('Choose one of the alternatives to use as the hook.');
          if (text !== null) s.voiceover = sug.selection ? s.voiceover.replace(sug.selection, text) : text;
          if (r.onScreenText) s.onScreenText = r.onScreenText;
        }
        const saved = await saveScript(org, p._id, { sections, caption, source: 'ai-edited', reason: sug.action === 'generate' ? 'Applied generated script' : `Applied: ${(VIDEO_SCRIPT_ACTION_LABELS as Record<string, string>)[sug.action] ?? sug.action}`, by: a.userId, expectVersion: p.script.version });
        await this.afterScriptChange(req, a, o, p, saved.version, sections.length, saved.source);
      }
    }
    await VideoAiSuggestionModel.updateOne({ _id: sug._id, organizationId: org, status: 'READY' }, { $set: { status } });
    return this.suggestions(a, objectiveId);
  }

  /** Uses one of the proposed alternative hooks (explicit choice). */
  async useAlternativeHook(req: Request, a: RemotionActor, objectiveId: string, id: string, index: number) {
    const o = await this.videoObjective(a, objectiveId);
    const org = a.tenant.organizationId;
    if (!o.allowed.edit) throw Errors.forbidden('You cannot change this objective right now');
    const sug = await VideoAiSuggestionModel.findOne({ _id: id, organizationId: org, objectiveId: new Types.ObjectId(objectiveId), status: 'READY', action: 'alt_hooks' }).lean<VideoAiSuggestion>();
    const choice = sug?.result?.alternatives[index];
    if (!sug || !choice) throw Errors.conflict('That alternative is not available.');
    const p = await this.requireProject(a, objectiveId);
    this.requireEditable(a, p);
    if (!p.script || sug.basedOnVersion !== p.script.version) throw Errors.conflict('The script changed after this proposal was made. Ask again.');
    const sections = p.script.sections.map((s, i) => (i === 0 ? { ...s, voiceover: choice } : s));
    const saved = await saveScript(org, p._id, { sections, source: 'ai-edited', reason: 'Used an alternative hook', by: a.userId, expectVersion: p.script.version });
    await this.afterScriptChange(req, a, o, p, saved.version, sections.length, saved.source);
    await VideoAiSuggestionModel.updateOne({ _id: sug._id, organizationId: org }, { $set: { status: 'APPLIED' } });
    return this.suggestions(a, objectiveId);
  }

  async restoreScript(req: Request, a: RemotionActor, objectiveId: string, number: number) {
    const o = await this.videoObjective(a, objectiveId);
    if (!o.allowed.edit) throw Errors.forbidden('You cannot change this objective right now');
    const p = await this.requireProject(a, objectiveId);
    this.requireEditable(a, p);
    const v = p.script?.versions.find((x) => x.number === number);
    if (!p.script || !v) throw Errors.notFound('Script version');
    const saved = await saveScript(a.tenant.organizationId, p._id, { sections: v.sections, source: 'manual', reason: `Restored version ${number}`, by: a.userId, expectVersion: p.script.version });
    await this.afterScriptChange(req, a, o, p, saved.version, v.sections.length, saved.source);
    return this.script(a, objectiveId);
  }

  // ── Scenes ─────────────────────────────────────────────────────────────

  async scenes(a: RemotionActor, objectiveId: string) {
    const o = await this.videoObjective(a, objectiveId);
    return this.project(a, objectiveId).then(async (r) => ({ ...r, strategyDurationSec: this.strategyOf(o)?.durationSec ?? null }));
  }

  private async persistScenes(req: Request, a: RemotionActor, o: ObjectiveDto, p: VideoProject, scenes: PlanScene[], reason: string) {
    const org = a.tenant.organizationId;
    const sop = p.sopSnapshot!;
    const problems = validateSceneStructure(scenes, p.assets);
    if (problems.length) throw Errors.badRequest(problems.join(' '));
    const { items } = await this.evidence(org, o.id);
    const plan = buildPlan(scenes, sop, this.strategyOf(o) ?? {}, items, p.assets);
    // Keep a scene plan's earlier research log notes? The plan is derived: it is rebuilt from the scenes and their cited evidence.
    const qa = validatePlan(plan, sop);
    const r = await VideoProjectModel.findOneAndUpdate({ _id: p._id, organizationId: org, version: p.version }, { $set: { plan, qa, status: 'PLANNED' }, $inc: { version: 1 } }, { returnDocument: 'after' }).lean<VideoProject>();
    if (!r) throw Errors.conflict('The video changed. Reload and try again.');
    const total = scenes.reduce((n, s) => n + s.durationSec, 0);
    const scenePlan = { projectId: String(p._id), scenes: scenes.length, totalSeconds: total, builtAt: new Date().toISOString() };
    const output = { ...this.out(o, 'scene-planning'), scenePlan };
    if (this.stepDone(o, 'scene-planning')) await this.objectives.saveStep(req, this.objActor(a), o.id, 'scene-planning', { output });
    else await this.objectives.recordStepOutput(req, this.objActor(a), o.id, 'scene-planning', { scenePlan }, { type: 'STEP_SAVED', text: reason }).catch(() => undefined);
    await this.syncLibrary(r);
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.REMOTION_SCENES, resourceType: 'VideoProject', resourceId: p._id, metadata: { scenes: scenes.length, totalSeconds: total, reason } });
    return r;
  }

  /** Builds the scene plan from the script (deterministic). An existing plan is only replaced when asked. */
  async buildScenes(req: Request, a: RemotionActor, objectiveId: string, replace: boolean) {
    const o = await this.videoObjective(a, objectiveId);
    if (!o.allowed.edit) throw Errors.forbidden('You cannot change this objective right now');
    const p = await this.requireProject(a, objectiveId);
    this.requireEditable(a, p);
    if (!p.script?.sections.length) throw Errors.conflict('Write the script first.');
    if (p.plan?.scenes.length && !replace) throw Errors.conflict('A scene plan already exists. Choose to replace it.');
    const { items } = await this.evidence(a.tenant.organizationId, objectiveId);
    const scenes = scriptToScenes(p.script.sections, p.sopSnapshot!, this.strategyOf(o) ?? {}, items, replace ? (p.plan?.scenes ?? []) : []);
    await this.persistScenes(req, a, o, p, scenes, replace ? 'Rebuilt the scene plan from the script' : 'Built the scene plan from the script');
    return this.scenes(a, objectiveId);
  }

  /** Saves a person's scene edits: add, remove, reorder, retime and rewrite are all one validated replacement. */
  async saveScenes(req: Request, a: RemotionActor, objectiveId: string, scenes: SceneInput[], version: number) {
    const o = await this.videoObjective(a, objectiveId);
    if (!o.allowed.edit) throw Errors.forbidden('You cannot change this objective right now');
    const p = await this.requireProject(a, objectiveId);
    this.requireEditable(a, p);
    if (version !== p.version) throw Errors.conflict('The video changed. Reload and try again.');
    const next: PlanScene[] = scenes.map((s) => ({ ...s, source: p.plan?.scenes.find((x) => x.id === s.id)?.source ?? null }));
    await this.persistScenes(req, a, o, p, next, 'Edited the scenes');
    return this.scenes(a, objectiveId);
  }

  /** Scales scene durations to the strategy's target (or a given number of seconds). */
  async fitScenes(req: Request, a: RemotionActor, objectiveId: string, targetSec?: number) {
    const o = await this.videoObjective(a, objectiveId);
    if (!o.allowed.edit) throw Errors.forbidden('You cannot change this objective right now');
    const p = await this.requireProject(a, objectiveId);
    this.requireEditable(a, p);
    if (!p.plan?.scenes.length) throw Errors.conflict('There are no scenes yet.');
    const fromStrategy = Number(this.strategyOf(o)?.durationSec);
    const target = targetSec ?? (fromStrategy > 0 ? fromStrategy : Math.round((p.sopSnapshot!.durationRange.min + p.sopSnapshot!.durationRange.max) / 2));
    const clamped = Math.min(p.sopSnapshot!.durationRange.max, Math.max(p.sopSnapshot!.durationRange.min, target));
    await this.persistScenes(req, a, o, p, fitDurations(p.plan.scenes, clamped), `Fitted scene durations to ${clamped} s`);
    return this.scenes(a, objectiveId);
  }

  async regenerateScene(req: Request, a: RemotionActor, objectiveId: string, sceneId: string, instruction?: string) {
    this.assertContent(a, P.CONTENT_GENERATE);
    if (!has(a.tenant, P.AI_USE)) throw Errors.forbidden('Your role cannot use AI');
    const o = await this.videoObjective(a, objectiveId);
    const p = await this.requireProject(a, objectiveId);
    this.requireEditable(a, p);
    const scene = p.plan?.scenes.find((s) => s.id === sceneId);
    if (!scene) throw Errors.notFound('Scene');
    return this.submitSuggestion(req, a, o, p, { action: 'scene', target: `scene:${sceneId}`, instruction: instruction ?? null, tone: null, selection: null, original: JSON.stringify({ heading: scene.heading, body: scene.body, visual: scene.visual }).slice(0, 5000), basedOnVersion: p.version }, 'VIDEO_SCENE');
  }

  private async applySceneProposal(req: Request, a: RemotionActor, o: ObjectiveDto, p: VideoProject, sug: VideoAiSuggestion) {
    const id = sug.target.replace(/^scene:/, '');
    const f = sug.result?.scene as Record<string, string> | null;
    if (!f || !p.plan) throw Errors.conflict('This suggestion has no scene.');
    if (sug.basedOnVersion !== p.version) throw Errors.conflict('The scenes changed after this proposal was made. Ask again.');
    const scenes = p.plan.scenes.map((s) => (s.id === id ? { ...s, heading: f.heading ?? s.heading, body: f.body ?? s.body, caption: f.caption ?? s.caption, visual: f.visual ?? s.visual, background: f.background ?? s.background, graphic: f.graphic ?? s.graphic, transition: f.transition ?? s.transition, typography: f.typography ?? s.typography, motion: f.motion ?? s.motion } : s));
    if (!scenes.some((s) => s.id === id)) throw Errors.notFound('Scene');
    await this.persistScenes(req, a, o, p, scenes, `Applied a regenerated scene (${id})`);
  }

  /** Re-plans the whole video with the AI planner, using the written script as the story. */
  async aiPlan(req: Request, a: RemotionActor, objectiveId: string) {
    const p = await this.requireProject(a, objectiveId);
    await this.videoObjective(a, objectiveId);
    if (!p.script?.sections.length) throw Errors.conflict('Write the script first.');
    return this.video.plan(req, this.aiActor(a), String(p._id));
  }

  // ── Assets ─────────────────────────────────────────────────────────────

  async addAsset(req: Request, a: RemotionActor, objectiveId: string, fileName: string, data: Buffer, source: string, license: string) {
    const o = await this.videoObjective(a, objectiveId);
    this.assertContent(a, P.CONTENT_ASSETS_MANAGE);
    if (!o.allowed.edit) throw Errors.forbidden('You cannot change this objective right now');
    const p = await this.requireProject(a, objectiveId);
    this.requireEditable(a, p);
    if (!data.length || data.length > VIDEO_OBJECTIVE_LIMITS.assetBytes) throw new AppError(422, 'VALIDATION_ERROR', `Images must be 1 byte to ${Math.round(VIDEO_OBJECTIVE_LIMITS.assetBytes / 1_048_576)} MB.`);
    const type = IMAGE_MAGIC.find((m) => m.test(data))?.type;
    if (!type) throw new AppError(422, 'VALIDATION_ERROR', 'Only PNG, JPEG and WebP images are accepted (the file content is checked).');
    if (p.assets.length >= VIDEO_OBJECTIVE_LIMITS.assetsPerProject) throw Errors.conflict(`A video holds at most ${VIDEO_OBJECTIVE_LIMITS.assetsPerProject} images.`);
    const id = createHash('sha256').update(data).digest('hex').slice(0, 12);
    if (p.assets.some((x) => x.id === id)) throw Errors.conflict('This image is already attached.');
    const storageKey = `${String(a.tenant.organizationId)}/video-assets/${String(p._id)}-${id}`;
    await (await storageFor(this.ctx, a.tenant.organizationId)).put(storageKey, data, type);
    const asset: VideoAsset = { id, fileName: fileName.replace(/[^\w. -]/g, '_').slice(0, 120) || 'image', contentType: type, sizeBytes: data.length, storageKey, source: ['OFFICIAL', 'GENERATE', 'STOCK', 'FILM'].includes(source) ? source : 'FILM', license: license.slice(0, 300), uploadedBy: a.userId, uploadedAt: new Date() };
    await VideoProjectModel.updateOne({ _id: p._id, organizationId: p.organizationId }, { $push: { assets: asset } });
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.REMOTION_ASSET, resourceType: 'VideoProject', resourceId: p._id, metadata: { event: 'added', sizeBytes: data.length, type } });
    return this.project(a, objectiveId);
  }

  async assetFile(a: RemotionActor, objectiveId: string, assetId: string) {
    await this.videoObjective(a, objectiveId);
    const p = await this.requireProject(a, objectiveId);
    const asset = p.assets.find((x) => x.id === assetId);
    if (!asset) throw Errors.notFound('Image');
    const file = await (await storageFor(this.ctx, a.tenant.organizationId)).get(asset.storageKey);
    if (!file) throw Errors.notFound('Image');
    return { data: file.data, contentType: asset.contentType, fileName: asset.fileName };
  }

  async removeAsset(req: Request, a: RemotionActor, objectiveId: string, assetId: string) {
    const o = await this.videoObjective(a, objectiveId);
    this.assertContent(a, P.CONTENT_ASSETS_MANAGE);
    if (!o.allowed.edit) throw Errors.forbidden('You cannot change this objective right now');
    const p = await this.requireProject(a, objectiveId);
    this.requireEditable(a, p);
    const asset = p.assets.find((x) => x.id === assetId);
    if (!asset) throw Errors.notFound('Image');
    if (p.plan?.scenes.some((s) => s.imageAssetId === assetId) || p.publicationPrep?.thumbnailAssetId === assetId) throw Errors.conflict('This image is used by a scene or the thumbnail. Replace it there first.');
    await VideoProjectModel.updateOne({ _id: p._id, organizationId: p.organizationId }, { $pull: { assets: { id: assetId } } });
    await (await storageFor(this.ctx, a.tenant.organizationId)).delete(asset.storageKey).catch(() => undefined);
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.REMOTION_ASSET, resourceType: 'VideoProject', resourceId: p._id, metadata: { event: 'removed' } });
    return this.project(a, objectiveId);
  }

  // ── Production ─────────────────────────────────────────────────────────

  /** What must be true before a render starts. Problems block the render; warnings do not. */
  async production(a: RemotionActor, objectiveId: string): Promise<ProductionView> {
    await this.videoObjective(a, objectiveId);
    const p = await this.projectOf(a.tenant.organizationId, objectiveId);
    const composition = VIDEO_COMPOSITIONS.find((c) => c.id === p?.compositionId) ?? VIDEO_COMPOSITIONS[0];
    const checks: Array<{ id: string; label: string; ok: boolean; severity: 'BLOCKER' | 'WARNING'; detail: string }> = [];
    if (p) {
      const plan = p.plan;
      const sop = p.sopSnapshot!;
      checks.push({ id: 'plan', label: 'A scene plan exists', ok: Boolean(plan?.scenes.length), severity: 'BLOCKER', detail: plan ? `${plan.scenes.length} scenes.` : 'Build the scene plan first.' });
      if (plan) {
        const total = plan.scenes.reduce((n, s) => n + s.durationSec, 0);
        checks.push({ id: 'duration', label: 'Duration is within the SOP range', ok: total >= sop.durationRange.min && total <= sop.durationRange.max, severity: 'BLOCKER', detail: `${Math.round(total * 10) / 10} s (SOP ${sop.durationRange.min}–${sop.durationRange.max} s).` });
        const incompatible = plan.scenes.filter((s) => !(composition.sceneKinds as readonly string[]).includes(s.kind));
        checks.push({ id: 'composition', label: `Scenes are supported by ${composition.label}`, ok: !incompatible.length, severity: 'BLOCKER', detail: incompatible.length ? `Unsupported: ${incompatible.map((s) => `${s.id} (${s.kind})`).join(', ')}.` : 'Every scene kind is supported.' });
        const missing = plan.scenes.filter((s) => s.imageAssetId && !p.assets.some((x) => x.id === s.imageAssetId));
        checks.push({ id: 'assets', label: 'Scene images are available', ok: !missing.length, severity: 'BLOCKER', detail: missing.length ? `Missing images in: ${missing.map((s) => s.id).join(', ')}.` : `${plan.scenes.filter((s) => s.imageAssetId).length} scene image(s) attached.` });
        const empty = plan.scenes.filter((s) => !s.heading.trim() && !s.body.trim() && !s.items.length && !s.data.length);
        checks.push({ id: 'content', label: 'Every scene has something to show', ok: !empty.length, severity: 'BLOCKER', detail: empty.length ? `No text in: ${empty.map((s) => s.id).join(', ')}.` : 'All scenes have on-screen content.' });
        for (const q of p.qa.filter((x) => !x.passed)) checks.push({ id: `qa-${q.rule}`, label: q.rule, ok: false, severity: q.severity, detail: q.detail });
        const logo = plan.assetInventory.find((x) => /logo/i.test(`${x.need} ${x.type}`) && x.status === 'NEEDED');
        if (logo) checks.push({ id: 'logo', label: 'Official logo file', ok: false, severity: 'WARNING', detail: 'The approved logo is not attached; the end card renders text only.' });
      }
    }
    const dto = p ? await this.video.dto(this.aiActor(a), (await this.video.find(this.aiActor(a), String(p._id))) as VideoProject) : null;
    return {
      composition, compositions: VIDEO_COMPOSITIONS, format: p?.sopSnapshot ? { width: p.sopSnapshot.format.width, height: p.sopSnapshot.format.height, fps: p.sopSnapshot.format.fps, source: 'The organization SOP. It cannot be changed per video.' } : null,
      checks, canRender: Boolean(p) && !checks.some((c) => !c.ok && c.severity === 'BLOCKER') && Boolean(dto?.allowed.render),
      capability: dto?.capabilities.rendering ?? { available: false, reason: 'Create the video first.' }, renders: dto?.renders ?? [], status: dto?.status ?? null,
      monthlyLimit: this.ctx.config.media.monthlyRenderLimit,
    };
  }

  /** Starts a render (or a retry) through the existing render pipeline: one at a time, monthly limit, isolated process. */
  async render(req: Request, a: RemotionActor, objectiveId: string, version: number) {
    const o = await this.videoObjective(a, objectiveId);
    this.assertContent(a, P.MEDIA_GENERATE);
    if (!o.allowed.edit) throw Errors.forbidden('You cannot change this objective right now');
    const p = await this.requireProject(a, objectiveId);
    if (version !== p.version) throw Errors.conflict('The video changed. Reload and try again.');
    const prod = await this.production(a, objectiveId);
    const bad = prod.checks.filter((c) => !c.ok && c.severity === 'BLOCKER');
    if (bad.length) throw new AppError(409, 'CONFLICT', `Fix before rendering: ${bad.map((c) => c.label).join('; ')}.`);
    await this.video.render(req, this.aiActor(a), String(p._id), {
      beforeSettled: async ({ ok, index, meta }) => {
        if (ok) await this.objectives.recordStepOutput(null, this.objActor(a), objectiveId, 'production', { render: { projectId: String(p._id), renderIndex: index, at: new Date().toISOString(), durationSeconds: meta?.durationInSeconds ?? null, width: meta?.width ?? null, height: meta?.height ?? null } }, { type: 'STEP_SAVED', text: `Render ${index + 1} finished` }).catch(() => undefined);
      },
      onSettled: async () => {
        const fresh = await VideoProjectModel.findOne({ _id: p._id, organizationId: p.organizationId }).lean<VideoProject>();
        if (fresh) await this.syncLibrary(fresh);
      },
    });
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.REMOTION_RENDER, resourceType: 'VideoProject', resourceId: p._id, metadata: { objectiveId, scenes: p.plan?.scenes.length ?? 0 } });
    return this.project(a, objectiveId);
  }

  async renderFile(a: RemotionActor, objectiveId: string, index: number) {
    await this.videoObjective(a, objectiveId);
    const p = await this.requireProject(a, objectiveId);
    return this.video.renderFile(this.aiActor(a), String(p._id), index);
  }

  // ── Review bridge ──────────────────────────────────────────────────────

  protected deliverableId(o: ObjectiveDto, projectId: string) {
    return o.deliverables.find((d) => d.kind === 'VIDEO_RENDER' && d.ref?.refId === projectId)?.id ?? null;
  }

  async requestReview(req: Request, a: RemotionActor, objectiveId: string, note?: string) {
    const o = await this.videoObjective(a, objectiveId);
    if (!o.allowed.requestReview) throw Errors.forbidden('You cannot request a review of this objective');
    const p = await this.requireProject(a, objectiveId);
    if (p.status !== 'RENDERED') throw Errors.conflict('Render the video, and check it, before asking for a review. Editing after a render needs a new render.');
    if (!p.renders.some((r) => r.status === 'SUCCEEDED')) throw Errors.conflict('There is no rendered video to review.');
    const outdated = staleRender(p);
    if (outdated) throw Errors.conflict(outdated);
    const deliverableId = this.deliverableId(o, String(p._id));
    if (!deliverableId) throw Errors.conflict('The video is not registered as a deliverable.');
    await this.video.review(req, this.aiActor(a), String(p._id), { action: 'submit', checklist: [], version: p.version } as never);
    const dto = await this.objectives.requestReview(req, this.objActor(a), objectiveId, { kind: 'DELIVERABLE', deliverableId, ...(note && { note }) } as never);
    const fresh = await this.projectOf(a.tenant.organizationId, objectiveId);
    if (fresh) await this.syncLibrary(fresh);
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.REMOTION_REVIEW, resourceType: 'VideoProject', resourceId: p._id, metadata: { event: 'requested', objectiveId } });
    return dto;
  }

  /** A reviewer confirms items of the SOP's QA checklist after watching the video. */
  async setChecklist(req: Request, a: RemotionActor, objectiveId: string, items: string[]) {
    await this.videoObjective(a, objectiveId);
    this.assertContent(a, P.CONTENT_APPROVE);
    const p = await this.requireProject(a, objectiveId);
    if (p.status !== 'IN_REVIEW') throw Errors.conflict('The checklist is confirmed while the video is in review.');
    const allowed = new Set(p.sopSnapshot?.policy?.qaChecklist.flatMap((g) => g.items) ?? []);
    const bad = items.filter((i) => allowed.size && !allowed.has(i));
    if (bad.length) throw Errors.badRequest('Unknown checklist item.');
    await VideoProjectModel.updateOne({ _id: p._id, organizationId: p.organizationId, status: 'IN_REVIEW' }, { $set: { qaConfirmed: [...new Set(items)] } });
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.REMOTION_REVIEW, resourceType: 'VideoProject', resourceId: p._id, metadata: { event: 'checklist', confirmed: items.length } });
    return this.project(a, objectiveId);
  }

  /** Approval needs the SOP's whole QA checklist and a rendered video. It runs before the decision is recorded. */
  protected async guardApproval(objectiveId: string, actor: ObjectiveActor) {
    const p = await this.projectOf(actor.tenant.organizationId, objectiveId);
    if (!p) throw Errors.badRequest('There is no video to approve.');
    if (!p.renders.some((r) => r.status === 'SUCCEEDED')) throw Errors.badRequest('There is no rendered video to approve.');
    const outdated = staleRender(p);
    if (outdated) throw Errors.conflict(outdated);
    const required = p.sopSnapshot?.policy?.qaChecklist.flatMap((g) => g.items) ?? [];
    const missing = required.filter((i) => !p.qaConfirmed.includes(i));
    if (missing.length) throw Errors.badRequest(`Confirm every item of the SOP's QA checklist first (${missing.length} not confirmed).`);
    if (!required.length && p.qaConfirmed.length < 1) throw Errors.badRequest('Confirm that you watched the video before approving it.');
  }

  protected async setProjectStatus(p: VideoProject, from: VideoProject['status'], to: VideoProject['status'], entry: { action: string; note: string | null; by: Types.ObjectId | null; checklist: string[] }) {
    await VideoProjectModel.updateOne({ _id: p._id, organizationId: p.organizationId, status: from }, { $set: { status: to }, $push: { review: { ...entry, at: new Date() } }, $inc: { version: 1 } });
  }

  protected async onReview(objectiveId: string, outcome: 'approved' | 'rejected' | 'withdrawn', comment: string | null, actor: ObjectiveActor) {
    const p = await this.projectOf(actor.tenant.organizationId, objectiveId);
    // The video may already have been approved in Video production; the objective still records its own decision.
    if (!p || (p.status !== 'IN_REVIEW' && !(outcome === 'approved' && p.status === 'APPROVED'))) return;
    if (p.status === 'APPROVED') {
      await this.objectives.recordStepOutput(null, actor, objectiveId, 'review', { approval: await this.approvalRecord(actor, p, comment) }).catch(() => undefined);
      return;
    }
    if (outcome === 'approved') await this.setProjectStatus(p, 'IN_REVIEW', 'APPROVED', { action: 'approve', note: comment, by: actor.userId, checklist: p.qaConfirmed });
    else if (outcome === 'rejected') await this.setProjectStatus(p, 'IN_REVIEW', 'CHANGES_REQUESTED', { action: 'request_changes', note: comment, by: actor.userId, checklist: [] });
    else await this.setProjectStatus(p, 'IN_REVIEW', 'RENDERED', { action: 'withdraw', note: 'Review withdrawn', by: actor.userId, checklist: [] });
    await VideoProjectModel.updateOne({ _id: p._id, organizationId: p.organizationId }, { $set: { qaConfirmed: [] } });
    await this.objectives.recordStepOutput(null, actor, objectiveId, 'review', outcome === 'approved' ? { approval: await this.approvalRecord(actor, p, comment) } : { approval: null }).catch(() => undefined);
    const fresh = await this.projectOf(actor.tenant.organizationId, objectiveId);
    if (fresh) await this.syncLibrary(fresh);
    await this.ctx.audit.record({ organizationId: actor.tenant.organizationId, actorUserId: actor.userId, actorType: 'user', action: AUDIT_ACTIONS.REMOTION_REVIEW, resourceType: 'VideoProject', resourceId: p._id, metadata: { outcome } });
  }

  private async approvalRecord(actor: ObjectiveActor, p: VideoProject, comment: string | null) {
    const reviewer = (await UserModel.findById(actor.userId, { name: 1 }).lean<{ name: string }>())?.name ?? null;
    return { approvedAt: new Date().toISOString(), reviewer, comment, projectId: String(p._id), renderIndex: approvedRender(p) };
  }

  /** Approved video must be reopened to be edited; this withdraws the approval and flags what rested on it. */
  async reopenApproved(req: Request, a: RemotionActor, objectiveId: string) {
    const o = await this.videoObjective(a, objectiveId);
    const p = await this.requireProject(a, objectiveId);
    if (p.status !== 'APPROVED') throw Errors.conflict('Only an approved video is reopened.');
    if (p.publications.length) throw Errors.conflict('A publication is recorded for this video. Make a new version as a new objective.');
    if (!(String(p.ownerId) === String(a.userId) || has(a.tenant, P.CONTENT_MANAGE))) throw Errors.forbidden('You cannot reopen this video');
    await this.setProjectStatus(p, 'APPROVED', 'RENDERED', { action: 'reopen', note: null, by: a.userId, checklist: [] });
    if (o.workflow.version >= 2) await this.approvals.reconcile(this.objActor(a), o.id);
    else {
      const did = this.deliverableId(o, String(p._id));
      if (did) await this.objectives.resetDeliverableApproval(this.objActor(a), objectiveId, did);
      await this.objectives.recordStepOutput(null, this.objActor(a), objectiveId, 'review', { approval: null }).catch(() => undefined);
      await this.objectives.reopenStep(req, this.objActor(a), objectiveId, 'review').catch(() => undefined);
    }
    const dto = await this.objectives.get(this.objActor(a), objectiveId);
    const fresh = await this.projectOf(a.tenant.organizationId, objectiveId);
    if (fresh) await this.syncLibrary(fresh);
    return dto;
  }

  // ── Publishing ─────────────────────────────────────────────────────────

  protected defaultPrep(o: ObjectiveDto, p: VideoProject) {
    const strategy = this.strategyOf(o);
    const opp = (o.steps.find((s) => s.id === 'opportunity')?.output.opportunity ?? {}) as { country?: string | null; city?: string | null };
    const platform = String(strategy?.platform ?? '').toLowerCase();
    const destination = (Object.entries(VIDEO_DESTINATIONS).find(([, d]) => platform && d.label.toLowerCase() === platform)?.[0] ?? 'INSTAGRAM_REELS') as keyof typeof VIDEO_DESTINATIONS;
    const tag = (s: string) => s.replace(/[^\p{L}\p{N}]+/gu, ' ').trim().split(' ').map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join('');
    // Hashtags come from the opportunity's own places; none claims popularity.
    const hashtags = [...new Set(['StudentAccommodation', opp.city ? tag(opp.city) : '', opp.country ? `StudyIn${tag(opp.country)}` : '', 'StudentHousing'].filter(Boolean))].slice(0, VIDEO_DESTINATIONS[destination].hashtagsMax);
    return { destination: destination as string, caption: p.script?.caption || String(strategy?.coreMessage ?? ''), description: String(strategy?.coreMessage ?? ''), cta: String(strategy?.cta ?? ''), hashtags, thumbnailAssetId: (p.assets[0]?.id ?? null) as string | null, scheduledDate: null as string | null, renderIndex: null as number | null };
  }

  async publishing(a: RemotionActor, objectiveId: string) {
    await this.videoObjective(a, objectiveId);
    const p = await this.requireProject(a, objectiveId);
    await this.approvals.reconcile(this.objActor(a), objectiveId, { bySystem: true });
    const o = await this.videoObjective(a, objectiveId);
    const approved = await this.approvals.holds(this.objActor(a), objectiveId);
    const dto = await this.video.dto(this.aiActor(a), (await this.video.find(this.aiActor(a), String(p._id))) as VideoProject);
    const health = await new IntegrationHealthService(this.ctx).registry(a.tenant.organizationId).catch(() => []);
    const pub = health.find((h) => h.entry.id === 'publishing');
    const prep = p.publicationPrep ? { ...p.publicationPrep, updatedAt: iso(p.publicationPrep.updatedAt) } : { ...this.defaultPrep(o, p), updatedAt: null };
    const chosen = prep.renderIndex ?? approvedRender(p);
    const unreviewed = (p.status === 'APPROVED' || p.status === 'IN_REVIEW') && chosen !== approvedRender(p);
    const dest = VIDEO_DESTINATIONS[(prep.destination as keyof typeof VIDEO_DESTINATIONS) in VIDEO_DESTINATIONS ? (prep.destination as keyof typeof VIDEO_DESTINATIONS) : 'OTHER'];
    const users = await UserModel.find({ _id: { $in: p.publications.map((x) => x.recordedBy).filter(Boolean) } }, { name: 1 }).lean<Array<{ _id: Types.ObjectId; name: string }>>();
    const hashtags = prep.hashtags.length;
    const checks = [
      { id: 'approved', label: 'Approved by a reviewer', ok: approved, detail: `Status: ${p.status.toLowerCase().replace('_', ' ')}.${!approved && p.status === 'APPROVED' ? ' The objective’s approval no longer covers it: reopen the video and ask for a review again.' : ''}` },
      { id: 'render', label: 'A rendered video is selected', ok: !unreviewed && chosen !== null && p.renders[chosen]?.status === 'SUCCEEDED', detail: unreviewed ? 'The selected render is not the one that was reviewed.' : chosen !== null ? `Render ${chosen + 1}.` : 'There is no successful render.' },
      { id: 'caption', label: 'A caption is written', ok: Boolean(prep.caption.trim()), detail: `${prep.caption.length} of about ${dest.captionMax} characters for ${dest.label}.` },
      { id: 'caption-length', label: 'The caption fits the destination', ok: prep.caption.length <= dest.captionMax, detail: `${dest.label} captions are typically up to ${dest.captionMax} characters.` },
      { id: 'cta', label: 'A single call to action is set', ok: Boolean(prep.cta.trim()), detail: prep.cta || 'Add the call to action people should take.' },
      { id: 'hashtags', label: 'Hashtags suit the destination', ok: hashtags <= dest.hashtagsMax, detail: `${hashtags} hashtag(s); about ${dest.hashtagsMax} is typical at most for ${dest.label}.` },
    ];
    return {
      projectId: String(p._id), status: p.status, allowed: { ...dto.allowed, schedule: has(a.tenant, P.CONTENT_SCHEDULE), recordPublication: has(a.tenant, P.CONTENT_APPROVE) }, prep, destinations: VIDEO_DESTINATIONS, checks,
      integration: { available: false, reason: pub?.availability === 'planned' || !pub ? 'No publishing integration is built yet. Export the video, publish it yourself, then record the publication here.' : 'No publishing destination is connected.', setupPath: pub?.setupPath ?? null },
      renders: dto.renders.filter((r) => r.status === 'SUCCEEDED'), assets: p.assets.map((x) => ({ id: x.id, fileName: x.fileName, fileUrl: `${this.routeBase}/${objectiveId}/assets/${x.id}/file` })),
      publications: p.publications.map((x) => ({ destination: x.destination, url: x.url, publishedAt: x.publishedAt, note: x.note, recordedAt: iso(x.recordedAt), by: x.recordedBy ? (users.find((u) => String(u._id) === String(x.recordedBy))?.name ?? null) : null, renderIndex: x.renderIndex })),
      history: p.review.slice(-20).reverse().map((r) => ({ event: r.action, at: iso(r.at)!, note: r.note })),
    };
  }

  async savePrep(req: Request, a: RemotionActor, objectiveId: string, input: VideoPublishPrepInput) {
    const o = await this.videoObjective(a, objectiveId);
    if (!o.allowed.edit) throw Errors.forbidden('You cannot change this objective right now');
    const p = await this.requireProject(a, objectiveId);
    if (!has(a.tenant, P.CONTENT_UPDATE)) throw Errors.forbidden('You cannot edit this video');
    if (input.thumbnailAssetId && !p.assets.some((x) => x.id === input.thumbnailAssetId)) throw Errors.badRequest('The thumbnail must be one of the video’s images.');
    if (input.renderIndex !== null && p.renders[input.renderIndex]?.status !== 'SUCCEEDED') throw Errors.badRequest('Choose a successful render.');
    if ((p.status === 'APPROVED' || p.status === 'IN_REVIEW') && input.renderIndex !== null && input.renderIndex !== approvedRender(p)) throw Errors.conflict('Only the reviewed render can be selected while the video is in review or approved.');
    const prep = { ...input, scheduledDate: input.scheduledDate ?? null, hashtags: [...new Set(input.hashtags.map((h) => (h.startsWith('#') ? h : `#${h}`)))], updatedAt: new Date() };
    await VideoProjectModel.updateOne({ _id: p._id, organizationId: p.organizationId }, { $set: { publicationPrep: prep } });
    await this.objectives.recordStepOutput(req, this.objActor(a), objectiveId, 'publishing', { prepared: { destination: prep.destination, updatedAt: prep.updatedAt.toISOString() } }, { type: 'STEP_SAVED', text: 'Saved publishing preparation' }).catch(() => undefined);
    const fresh = await this.projectOf(a.tenant.organizationId, objectiveId);
    if (fresh) await this.syncLibrary(fresh);
    return this.publishing(a, objectiveId);
  }

  /** A person confirms the video was published elsewhere. Needs an approved video; nothing is sent anywhere. */
  async recordPublication(req: Request, a: RemotionActor, objectiveId: string, input: VideoPublicationInput) {
    const o = await this.videoObjective(a, objectiveId);
    if (!has(a.tenant, P.CONTENT_APPROVE) && !has(a.tenant, P.CONTENT_MANAGE)) throw Errors.forbidden('You cannot record publications');
    const p = await this.requireProject(a, objectiveId);
    if (input.version !== p.version) throw Errors.conflict('The video changed. Reload and try again.');
    if (p.status !== 'APPROVED') throw Errors.conflict('Only an approved video can be recorded as published.');
    if (!(await this.approvals.holds(this.objActor(a), objectiveId))) throw Errors.conflict('The video has not been approved in its current form. Reopen it and ask for a review.');
    const reviewed = approvedRender(p);
    if ((p.publicationPrep?.renderIndex ?? reviewed) !== reviewed) throw Errors.conflict('The selected render is not the one that was approved. Choose the approved render in the publishing preparation.');
    const record = { destination: input.destination, url: input.url ?? null, publishedAt: input.publishedAt ?? null, note: input.note ?? null, recordedAt: new Date(), recordedBy: a.userId, renderIndex: reviewed };
    await VideoProjectModel.updateOne({ _id: p._id, organizationId: p.organizationId }, { $push: { publications: record }, $inc: { version: 1 } });
    await this.objectives.recordStepOutput(req, this.objActor(a), objectiveId, 'publishing', { publication: { destination: record.destination, url: record.url, publishedAt: record.publishedAt, recordedAt: record.recordedAt.toISOString(), method: 'MANUAL_RECORD' } }, { type: 'STEP_SAVED', text: `Recorded publication${record.url ? `: ${record.url}` : ''}` });
    const fresh = await this.projectOf(a.tenant.organizationId, objectiveId);
    if (fresh) await this.syncLibrary(fresh);
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.REMOTION_PUBLICATION, resourceType: 'VideoProject', resourceId: p._id, metadata: { destination: record.destination, hasUrl: Boolean(record.url) } });
    void o;
    return this.publishing(a, objectiveId);
  }

  async export(req: Request, a: RemotionActor, objectiveId: string, kind: 'package' | 'script' | 'storyboard') {
    const o = await this.videoObjective(a, objectiveId);
    this.assertContent(a, P.CONTENT_READ);
    const p = await this.requireProject(a, objectiveId);
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.REMOTION_EXPORT, resourceType: 'VideoProject', resourceId: p._id, metadata: { kind } });
    const slug = o.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 50) || 'video';
    const draft = p.status === 'APPROVED' ? '' : '-draft';
    if (kind === 'package') {
      const pkg = await this.video.productionPackage(this.aiActor(a), String(p._id));
      return { filename: `${slug}-production-package${draft}.json`, contentType: 'application/json', content: JSON.stringify({ ...pkg, script: p.script ? { version: p.script.version, caption: p.script.caption, sections: p.script.sections } : null, strategy: this.strategyOf(o), publicationPrep: p.publicationPrep, publications: p.publications.map((x) => ({ destination: x.destination, url: x.url, publishedAt: x.publishedAt })), status: p.status }, null, 2) };
    }
    if (kind === 'script') {
      const lines = [`# ${p.title}`, '', `Status: ${p.status.toLowerCase().replace('_', ' ')}${p.script ? ` · script version ${p.script.version}` : ''}`, ''];
      for (const s of p.script?.sections ?? []) lines.push(`## ${s.section} (${s.durationSec} s)`, '', `**Voice-over:** ${s.voiceover}`, '', `**On-screen text:** ${s.onScreenText || '—'}`, '', ...(s.sourceIds.length ? [`Sources: ${s.sourceIds.join(', ')}`, ''] : []));
      if (p.script?.caption) lines.push('## Caption', '', p.script.caption, '');
      return { filename: `${slug}-script${draft}.md`, contentType: 'text/markdown', content: lines.join('\n') };
    }
    const lines = [`# Storyboard: ${p.title}`, ''];
    (p.plan?.scenes ?? []).forEach((s, i) => lines.push(`## Scene ${i + 1}: ${s.section} · ${s.kind} · ${s.durationSec} s`, '', `- Heading: ${s.heading}`, `- Text: ${s.body}`, `- Voice-over: ${s.narration}`, `- Caption: ${s.caption || '—'}`, `- Visual: ${s.visual}`, `- Framing / camera: ${s.framing} / ${s.camera}`, `- Background: ${s.background || '—'}`, `- Transition: ${s.transition || '—'}`, `- Sources: ${s.sourceIds.join(', ') || '—'}`, ''));
    return { filename: `${slug}-storyboard${draft}.md`, contentType: 'text/markdown', content: lines.join('\n') };
  }

  // ── Measurement ────────────────────────────────────────────────────────

  async measurement(a: RemotionActor, objectiveId: string) {
    const o = await this.videoObjective(a, objectiveId);
    const p = await this.projectOf(a.tenant.organizationId, objectiveId);
    const health = await new IntegrationHealthService(this.ctx).registry(a.tenant.organizationId).catch(() => []);
    const meta = health.find((h) => h.entry.id === 'meta_ads');
    const entries = ((this.out(o, 'measurement').entries as unknown[] | undefined) ?? []) as Array<Record<string, unknown>>;
    const last = p?.publications.at(-1);
    return {
      publication: last ? { destination: last.destination, url: last.url, publishedAt: last.publishedAt } : null,
      analytics: {
        available: false,
        reason: 'No organic video analytics integration is built, so views, reach, watch time, completion rate, clicks and conversions cannot be measured here. Meta Ads metrics belong to paid campaigns and are not used for organic video.',
        requires: ['An Instagram / social insights integration for organic video views, reach, watch time and completion (not built yet)', 'Web analytics for clicks to the website and leads (not built yet)'],
        setupPath: '/workspace/service-settings', metaConnected: meta?.state === 'VERIFIED',
      },
      entries,
    };
  }

  async addMeasurementEntry(req: Request, a: RemotionActor, objectiveId: string, input: VideoMeasurementEntryInput) {
    const o = await this.videoObjective(a, objectiveId);
    const entries = ((this.out(o, 'measurement').entries as unknown[] | undefined) ?? []) as Array<Record<string, unknown>>;
    if (entries.length >= VIDEO_OBJECTIVE_LIMITS.measurementEntries) throw Errors.conflict('This objective holds the maximum number of measurement notes.');
    const by = (await UserModel.findById(a.userId, { name: 1 }).lean<{ name: string }>())?.name ?? null;
    const entry = { id: new Types.ObjectId().toString().slice(-10), at: new Date().toISOString(), observedOn: input.observedOn ?? null, by, note: input.note, metrics: input.metrics ?? null, source: 'manual' };
    return this.objectives.recordStepOutput(req, this.objActor(a), objectiveId, 'measurement', { entries: [...entries, entry] }, { type: 'STEP_SAVED', text: 'Added a measurement note' });
  }
}
