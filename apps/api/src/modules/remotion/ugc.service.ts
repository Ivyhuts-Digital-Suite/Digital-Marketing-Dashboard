import { createHash } from 'node:crypto';
import type { Request } from 'express';
import { Types } from 'mongoose';
import { AUDIT_ACTIONS, PERMISSIONS, RESEARCH_TYPE_DEFS, UGC_FOOTAGE_TYPES, UGC_LIMITS, VIDEO_COMPOSITIONS, type ResearchKind, type UGC_BRIEF_SECTIONS } from '@mp/shared';
import type { ObjectiveDto } from '@mp/types';
import type { UgcBriefInput, UgcSceneInput } from '@mp/validators';
import { AppError, Errors } from '../../lib/errors';
import { has } from '../ai/runtime/tenant';
import type { AppContext } from '../../app-context';
import type { AiModule } from '../ai/ai.routes';
import type { ObjectiveService } from '../objectives/objective.service';
import { createProcessProbe, rendererDir, type MediaProbe } from '../video/renderer';
import { VideoProjectModel, type UgcData, type UgcSceneRecord, type VideoProject } from '../video/models';
import { storageFor } from '../settings/runtime';
import { UgcFootageModel, type UgcFootage, type VideoAiSuggestion } from './models';
import { RemotionService, type RemotionActor } from './remotion.service';
import { evidenceItems, type EvidenceItem } from './script';
import { saveBrief, saveComposition } from './ugc-store';
import { syncUgcLibrary, blockersOf, briefFromStrategy, clipProblems, defaultComposition, NOT_APPLIED_TO_UGC, sceneText, validateUgc, type ClipSelection } from './ugc';
import { runInLabel } from '@mp/shared';
import { audienceWhere, subjectWords } from '../objectives/targeting';

const P = PERMISSIONS;
const iso = (d: Date | null | undefined) => (d ? new Date(d).toISOString() : null);
const MAX_RENDER_FOOTAGE_BYTES = 400 * 1024 * 1024;
const PROBE_TIMEOUT_MS = 60_000;

let probeOverride: MediaProbe | null = null;
/** Test seam: replace the isolated media probe (real probing is exercised in the browser review). */
export function setMediaProbe(p: MediaProbe | null) {
  probeOverride = p;
}

/** Recognises a video container from its first bytes (MP4/MOV 'ftyp', WebM/Matroska EBML). The client's content type is not trusted. */
export function sniffVideo(b: Buffer): 'video/mp4' | 'video/quicktime' | 'video/webm' | null {
  if (b.length > 12 && b.subarray(4, 8).toString('ascii') === 'ftyp') return b.subarray(8, 12).toString('ascii').startsWith('qt') ? 'video/quicktime' : 'video/mp4';
  if (b.length > 4 && b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return 'video/webm';
  return null;
}

export function footageDto(f: UgcFootage, usedBy = 0) {
  return {
    id: String(f._id), fileName: f.fileName, contentType: f.contentType, sizeBytes: f.sizeBytes, meta: f.meta, uploadedAt: iso(f.uploadedAt), usedBy,
    orientation: f.meta.width === f.meta.height ? 'SQUARE' : f.meta.width > f.meta.height ? 'LANDSCAPE' : 'PORTRAIT',
    fileUrl: `/ugc/footage/${String(f._id)}/file`,
  };
}

/**
 * The UGC video objective (Phase 6). It is the organic Remotion objective's service with a different front half: a creator brief
 * instead of a script, uploaded footage instead of written scenes, and a circular-frame composition. Research, review, publishing,
 * measurement, the library entry and rendering are the same code paths (one VideoProject, the existing render pipeline).
 */
export class UgcService extends RemotionService {
  protected override get objectiveType() {
    return 'UGC_VIDEO' as const;
  }
  protected override get opportunityKind() {
    return 'UGC' as const;
  }
  protected override get strategyTask() {
    return 'UGC_STRATEGY' as const;
  }
  private readonly objectivesSvc: ObjectiveService;

  constructor(ctx: AppContext, ai: AiModule) {
    super(ctx, ai);
    this.objectivesSvc = this.objectives;
  }

  private probe(): MediaProbe | null {
    if (probeOverride) return probeOverride;
    const dir = rendererDir(this.ctx.config.media.videoRendererDir);
    return dir ? createProcessProbe(dir) : null;
  }

  // ── Research ───────────────────────────────────────────────────────────

  protected override researchPlan(opp: Parameters<RemotionService['researchPlan']>[0], place: string, kind: ResearchKind) {
    return [
      // Research on one place needs a place; an idea about all listings has none.
      ...(opp.allListings ? [] : [{ type: kind, title: `${RESEARCH_TYPE_DEFS[kind].label}: ${place}`, context: { country: opp.country ?? undefined, city: opp.city ?? undefined, university: opp.university ?? undefined, topic: opp.topic } }]),
      { type: 'COMPETITOR_ADS' as ResearchKind, title: `Competitor video ads and messaging: ${opp.topic} (${place})`.slice(0, 160), context: { topic: `${opp.topic} ${subjectWords(opp)}`.trim(), country: opp.country ?? undefined } },
      { type: 'AUDIENCE' as ResearchKind, title: `Student housing concerns: ${opp.audience}`.slice(0, 160), context: { topic: `${opp.audience} housing concerns ${runInLabel(opp) || place}`.trim(), ...audienceWhere(opp) } },
    ];
  }

  // ── The project ────────────────────────────────────────────────────────

  /** Creates (once) the video project for this UGC objective, its Content Library entry and its deliverables. */
  private async ensureUgcProject(req: Request, a: RemotionActor, o: ObjectiveDto): Promise<VideoProject> {
    const org = a.tenant.organizationId;
    const existing = await this.projectOf(org, o.id);
    if (existing) {
      // A creation that stopped part way is completed here rather than left without its deliverable or library entry.
      if (o.allowed.edit && has(a.tenant, P.CONTENT_CREATE)) await this.registerProject(req, a, o, existing);
      return existing;
    }
    this.assertContent(a, P.CONTENT_CREATE);
    if (!o.allowed.edit) throw Errors.forbidden('You cannot change this objective right now');
    const opp = this.out(o, 'opportunity').opportunity as Record<string, unknown> | undefined;
    const strategy = this.strategyOf(o);
    if (!opp) throw Errors.conflict('Select an opportunity first.');
    if (!strategy) throw Errors.conflict('Create the strategy first.');
    const sop = await this.defaultSop(org);
    if (!sop) throw Errors.conflict('Set up a video production SOP first (Content Studio, Video production).');
    const { _id: _i, organizationId: _o, createdBy: _c, createdAt: _ca, updatedAt: _u, isDefault: _d, ...snapshot } = sop;
    let project: VideoProject;
    try {
      const empty: UgcData = { brief: null, clips: [], clipsUpdatedAt: null, composition: null };
      const [created] = await VideoProjectModel.create([{ organizationId: org, title: o.title.slice(0, 200), topic: String(opp.title ?? o.title).slice(0, 500), objective: String(strategy.marketingObjective ?? opp.rationale ?? '').slice(0, 500), audience: String(opp.audience ?? '').slice(0, 500), sopId: sop._id, sopSnapshot: snapshot, status: 'DRAFT', ownerId: a.userId, objectiveLink: { objectiveId: new Types.ObjectId(o.id), stepId: 'creator-brief' }, compositionId: 'UgcVideo', ugc: empty }]);
      project = created!.toObject();
    } catch (e) {
      const again = await this.projectOf(org, o.id);
      if (again) return again;
      throw e;
    }
    await this.registerProject(req, a, o, project);
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.VIDEO_PROJECT, resourceType: 'VideoProject', resourceId: project._id, metadata: { created: true, ugc: true, objectiveId: o.id } });
    return (await this.projectOf(org, o.id))!;
  }

  private async footageMap(org: Types.ObjectId, ids: string[], includeArchived = false) {
    const docs = ids.length ? await UgcFootageModel.find({ organizationId: org, _id: { $in: ids.filter((i) => Types.ObjectId.isValid(i)) }, ...(includeArchived ? {} : { archivedAt: null }) }).lean<UgcFootage[]>() : [];
    return new Map(docs.map((d) => [String(d._id), d]));
  }

  private targetOf(o: ObjectiveDto): number | null {
    const t = Number(this.strategyOf(o)?.durationSec);
    return t > 0 ? t : null;
  }

  /** Fresh UGC checks for a project (they depend on the footage and the research as they are now). */
  private async qaOf(a: { tenant: { organizationId: Types.ObjectId } }, o: ObjectiveDto, p: VideoProject) {
    const org = a.tenant.organizationId;
    const footage = await this.footageMap(org, [...new Set((p.ugc?.clips ?? []).map((c) => c.footageId))]);
    const { items } = await this.evidence(org, o.id);
    return validateUgc({ ugc: p.ugc ?? { brief: null, clips: [], clipsUpdatedAt: null, composition: null }, sop: p.sopSnapshot!, footage, assets: p.assets, evidence: items, targetSec: this.targetOf(o) });
  }

  protected override async syncLibrary(p: VideoProject) {
    await syncUgcLibrary(p);
  }

  /** The UGC view of the project: brief, selected clips with their footage, composition, checks. */
  override async project(a: RemotionActor, objectiveId: string) {
    const o = await this.videoObjective(a, objectiveId);
    const base = (await super.project(a, objectiveId)) as { project: Record<string, unknown> | null };
    const p = await this.projectOf(a.tenant.organizationId, objectiveId);
    if (!base.project || !p) return base;
    const ids = [...new Set((p.ugc?.clips ?? []).map((c) => c.footageId))];
    const footage = await this.footageMap(a.tenant.organizationId, ids, true);
    const comp = p.ugc?.composition;
    const total = (comp?.scenes ?? []).reduce((n, s) => n + s.durationSec, 0);
    const qa = p.ugc?.composition || p.ugc?.clips.length ? await this.qaOf(a, o, p) : [];
    return {
      project: {
        ...base.project,
        qa,
        ugc: {
          brief: p.ugc?.brief ? { version: p.ugc.brief.version, source: p.ugc.brief.source, updatedAt: iso(p.ugc.brief.updatedAt) } : null,
          clips: (p.ugc?.clips ?? []).map((c) => ({ ...c, footage: footage.get(c.footageId) ? footageDto(footage.get(c.footageId)!) : null })),
          composition: comp ? { version: comp.version, scenes: comp.scenes, totalSec: total, updatedAt: iso(comp.updatedAt), versions: comp.versions.map((v) => ({ number: v.number, at: iso(v.at), reason: v.reason, scenes: v.scenes.length })).reverse() } : null,
          targetSec: this.targetOf(o),
        },
        editable: this.canEditProject(a, p),
      },
    };
  }

  // ── Creator brief ──────────────────────────────────────────────────────

  async brief(a: RemotionActor, objectiveId: string) {
    const o = await this.videoObjective(a, objectiveId);
    const p = await this.projectOf(a.tenant.organizationId, objectiveId);
    const { items } = await this.evidence(a.tenant.organizationId, objectiveId);
    const ev = items.map((e) => ({ id: e.id, kind: e.kind, label: e.label, url: e.url, findingKind: e.findingKind }));
    const rec = p?.ugc?.brief;
    return {
      brief: rec ? { version: rec.version, brief: rec.brief, source: rec.source, updatedAt: iso(rec.updatedAt) } : null,
      versions: (rec?.versions ?? []).map((v) => ({ number: v.number, at: iso(v.at), reason: v.reason, brief: v.brief })).reverse(),
      evidence: ev,
      editable: p ? this.canEditProject(a, p) : o.allowed.edit && has(a.tenant, P.CONTENT_CREATE),
      hasStrategy: Boolean(this.strategyOf(o)),
    };
  }

  private async afterBriefChange(req: Request, a: RemotionActor, o: ObjectiveDto, p: VideoProject, version: number, source: string) {
    const output = { ...this.out(o, 'creator-brief'), brief: { projectId: String(p._id), version, source } };
    if (this.stepDone(o, 'creator-brief')) await this.objectives.saveStep(req, this.objActor(a), o.id, 'creator-brief', { output });
    else await this.objectives.recordStepOutput(req, this.objActor(a), o.id, 'creator-brief', { brief: output.brief }, { type: 'STEP_SAVED', text: `Saved creator brief version ${version}` });
    // Registered by whichever save first finds it missing, so one failed registration is not permanent.
    if (!o.deliverables.some((d) => d.kind === 'SCRIPT' && d.ref?.refId === String(p._id))) await this.objectives.addDeliverable(req, this.objActor(a), o.id, { kind: 'SCRIPT', title: `Creator brief: ${o.title}`.slice(0, 200), stepId: 'creator-brief', model: 'VideoProject', refId: String(p._id) } as never);
    await this.syncLibrary(p);
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.UGC_BRIEF, resourceType: 'VideoProject', resourceId: p._id, metadata: { version, source } });
  }

  /** Starts the brief from the strategy (no AI): every field traces to the strategy or the SOP. */
  async seedBrief(req: Request, a: RemotionActor, objectiveId: string) {
    const o = await this.videoObjective(a, objectiveId);
    if (!o.allowed.edit) throw Errors.forbidden('You cannot change this objective right now');
    const p = await this.ensureUgcProject(req, a, o);
    this.requireEditable(a, p);
    if (p.ugc?.brief) throw Errors.conflict('A brief already exists.');
    const brief = briefFromStrategy(this.strategyOf(o) as never, (this.out(o, 'opportunity').opportunity ?? {}) as never, p.sopSnapshot as never, o.title);
    const saved = await saveBrief(a.tenant.organizationId, p._id, { brief, source: 'manual', reason: 'Started from the strategy', by: a.userId, expectVersion: 0 });
    await this.afterBriefChange(req, a, o, p, saved.version, 'manual');
    return this.brief(a, objectiveId);
  }

  async saveBriefContent(req: Request, a: RemotionActor, objectiveId: string, brief: UgcBriefInput, version: number) {
    const o = await this.videoObjective(a, objectiveId);
    if (!o.allowed.edit) throw Errors.forbidden('You cannot change this objective right now');
    const p = await this.ensureUgcProject(req, a, o);
    this.requireEditable(a, p);
    const saved = await saveBrief(a.tenant.organizationId, p._id, { brief, source: p.ugc?.brief?.source === 'ai' ? 'ai-edited' : p.ugc?.brief ? p.ugc.brief.source : 'manual', reason: p.ugc?.brief ? 'Edited' : 'Written by hand', by: a.userId, expectVersion: version });
    await this.afterBriefChange(req, a, o, p, saved.version, saved.source);
    return this.brief(a, objectiveId);
  }

  async generateBrief(req: Request, a: RemotionActor, objectiveId: string, section: (typeof UGC_BRIEF_SECTIONS)[number] | undefined, instruction?: string) {
    this.assertContent(a, P.CONTENT_GENERATE);
    if (!has(a.tenant, P.AI_USE)) throw Errors.forbidden('Your role cannot use AI');
    const o = await this.videoObjective(a, objectiveId);
    const p = await this.ensureUgcProject(req, a, o);
    this.requireEditable(a, p);
    if (section && !p.ugc?.brief) throw Errors.conflict('Generate the whole brief first; sections can be regenerated after that.');
    return this.submitSuggestion(req, a, o, p, { action: section ? 'brief_section' : 'brief', target: section ? `section:${section}` : 'brief', instruction: instruction ?? null, tone: null, selection: null, original: '', basedOnVersion: p.ugc?.brief?.version ?? 0 }, 'UGC_BRIEF' as never);
  }

  protected override async applyBriefProposal(req: Request, a: RemotionActor, o: ObjectiveDto, p: VideoProject, sug: VideoAiSuggestion) {
    const r = sug.result?.brief as unknown as UgcBriefInput | null | undefined;
    if (!r) throw Errors.conflict('This suggestion has no brief.');
    const cur = p.ugc?.brief;
    if (!cur || sug.basedOnVersion !== cur.version) throw Errors.conflict('The brief changed after this proposal was made. Ask again.');
    const saved = await saveBrief(a.tenant.organizationId, p._id, { brief: r, source: 'ai-edited', reason: sug.action === 'brief' ? 'Applied generated brief' : `Applied regenerated section: ${sug.target.replace('section:', '')}`, by: a.userId, expectVersion: cur.version });
    await this.afterBriefChange(req, a, o, p, saved.version, 'ai-edited');
  }

  async restoreBrief(req: Request, a: RemotionActor, objectiveId: string, number: number) {
    const o = await this.videoObjective(a, objectiveId);
    if (!o.allowed.edit) throw Errors.forbidden('You cannot change this objective right now');
    const p = await this.requireProject(a, objectiveId);
    this.requireEditable(a, p);
    const v = p.ugc?.brief?.versions.find((x) => x.number === number);
    if (!p.ugc?.brief || !v) throw Errors.notFound('Brief version');
    const saved = await saveBrief(a.tenant.organizationId, p._id, { brief: v.brief as unknown as UgcBriefInput, source: 'manual', reason: `Restored version ${number}`, by: a.userId, expectVersion: p.ugc.brief.version });
    await this.afterBriefChange(req, a, o, p, saved.version, 'manual');
    return this.brief(a, objectiveId);
  }

  // ── Footage (organization level) ───────────────────────────────────────

  async listFootage(a: RemotionActor) {
    this.assertContent(a, P.CONTENT_READ);
    const org = a.tenant.organizationId;
    const rows = await UgcFootageModel.find({ organizationId: org, archivedAt: null }).sort({ uploadedAt: -1 }).limit(200).lean<UgcFootage[]>();
    const used = await VideoProjectModel.aggregate<{ _id: string; n: number }>([{ $match: { organizationId: org, ugc: { $ne: null } } }, { $unwind: '$ugc.clips' }, { $group: { _id: '$ugc.clips.footageId', n: { $addToSet: '$_id' } } }, { $project: { n: { $size: '$n' } } }]);
    const usage = new Map(used.map((u) => [u._id, u.n]));
    return { items: rows.map((f) => footageDto(f, usage.get(String(f._id)) ?? 0)), limits: { maxBytes: UGC_LIMITS.footageBytes, types: UGC_FOOTAGE_TYPES, maxSeconds: UGC_LIMITS.maxFootageSeconds } };
  }

  /** Stores raw creator footage after checking the container, reading its metadata in an isolated process and rejecting unusable files. */
  async uploadFootage(req: Request, a: RemotionActor, fileName: string, data: Buffer) {
    this.assertContent(a, P.CONTENT_ASSETS_MANAGE);
    const org = a.tenant.organizationId;
    if (!data.length) throw new AppError(422, 'VALIDATION_ERROR', 'The file is empty.');
    if (data.length > UGC_LIMITS.footageBytes) throw new AppError(413, 'VALIDATION_ERROR', `Footage can be at most ${Math.round(UGC_LIMITS.footageBytes / 1_048_576)} MB.`);
    const type = sniffVideo(data);
    if (!type) throw new AppError(422, 'VALIDATION_ERROR', 'Only MP4, MOV and WebM video is accepted (the file content is checked, not its name).');
    if ((await UgcFootageModel.countDocuments({ organizationId: org, archivedAt: null })) >= UGC_LIMITS.footagePerOrganization) throw Errors.conflict(`This organization holds the maximum of ${UGC_LIMITS.footagePerOrganization} footage files. Remove unused ones first.`);
    const sha256 = createHash('sha256').update(data).digest('hex');
    const dup = await UgcFootageModel.findOne({ organizationId: org, sha256 }).lean<UgcFootage>();
    if (dup && !dup.archivedAt) return { footage: footageDto(dup), duplicate: true };
    const probe = this.probe();
    if (!probe) throw new AppError(409, 'CONFLICT', 'Footage cannot be inspected on this server (the video renderer, apps/video, was not found).');
    const result = await probe(data, { timeoutMs: PROBE_TIMEOUT_MS });
    if (!result.ok) throw new AppError(422, 'VALIDATION_ERROR', `The file could not be read as a video: ${result.error}`);
    const m = result.meta;
    if (!(m.durationInSeconds > 0) || !m.width || !m.height) throw new AppError(422, 'VALIDATION_ERROR', 'The video has no readable duration or size.');
    if (m.durationInSeconds > UGC_LIMITS.maxFootageSeconds) throw new AppError(422, 'VALIDATION_ERROR', `Footage can be at most ${UGC_LIMITS.maxFootageSeconds / 60} minutes long.`);
    const id = new Types.ObjectId();
    const ext = type === 'video/quicktime' ? 'mov' : type === 'video/webm' ? 'webm' : 'mp4';
    const storageKey = `${String(org)}/ugc-footage/${String(id)}.${ext}`;
    await (await storageFor(this.ctx, org)).put(storageKey, data, type);
    const safe = fileName.replace(/[^\w. -]/g, '_').slice(0, 120) || 'footage';
    let doc: UgcFootage;
    try {
      if (dup?.archivedAt) await UgcFootageModel.deleteOne({ _id: dup._id, organizationId: org });
      doc = (await UgcFootageModel.create({ _id: id, organizationId: org, fileName: safe, contentType: type, sizeBytes: data.length, sha256, storageKey, meta: { durationInSeconds: m.durationInSeconds, width: m.width, height: m.height, fps: m.fps, codec: m.codec, hasAudio: m.hasAudio, audioCodec: m.audioCodec }, uploadedBy: a.userId, uploadedAt: new Date() })).toObject();
    } catch (e) {
      await (await storageFor(this.ctx, org)).delete(storageKey).catch(() => undefined);
      throw e;
    }
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.UGC_FOOTAGE, resourceType: 'UgcFootage', resourceId: doc._id, metadata: { event: 'uploaded', sizeBytes: data.length, type, durationSeconds: Math.round(m.durationInSeconds) } });
    return { footage: footageDto(doc), duplicate: false };
  }

  /** Streams footage to a member of the organization that owns it (the storage key is never exposed). */
  async footageFile(a: RemotionActor, footageId: string) {
    this.assertContent(a, P.CONTENT_READ);
    if (!Types.ObjectId.isValid(footageId)) throw Errors.notFound('Footage');
    const f = await UgcFootageModel.findOne({ _id: footageId, organizationId: a.tenant.organizationId, archivedAt: null }).lean<UgcFootage>();
    if (!f) throw Errors.notFound('Footage');
    const file = await (await storageFor(this.ctx, a.tenant.organizationId)).get(f.storageKey);
    if (!file) throw Errors.notFound('Footage');
    return { data: file.data, contentType: f.contentType, fileName: f.fileName };
  }

  /** Removes footage only when no video uses it. The original file and record are deleted together. */
  async removeFootage(req: Request, a: RemotionActor, footageId: string) {
    this.assertContent(a, P.CONTENT_ASSETS_MANAGE);
    const org = a.tenant.organizationId;
    if (!Types.ObjectId.isValid(footageId)) throw Errors.notFound('Footage');
    const f = await UgcFootageModel.findOne({ _id: footageId, organizationId: org, archivedAt: null }).lean<UgcFootage>();
    if (!f) throw Errors.notFound('Footage');
    if (String(f.uploadedBy) !== String(a.userId) && !has(a.tenant, P.CONTENT_MANAGE)) throw Errors.forbidden('Only the member who uploaded it, or a content manager, can remove this footage.');
    const users = await VideoProjectModel.countDocuments({ organizationId: org, 'ugc.clips.footageId': String(f._id) });
    if (users) throw Errors.conflict(`This footage is used by ${users} video${users === 1 ? '' : 's'}. Remove it from their clips first.`);
    await UgcFootageModel.deleteOne({ _id: f._id, organizationId: org });
    await (await storageFor(this.ctx, org)).delete(f.storageKey).catch(() => undefined);
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.UGC_FOOTAGE, resourceType: 'UgcFootage', resourceId: f._id, metadata: { event: 'removed' } });
    return this.listFootage(a);
  }

  // ── Clip selection ─────────────────────────────────────────────────────

  async footageStep(a: RemotionActor, objectiveId: string) {
    await this.videoObjective(a, objectiveId);
    const p = await this.projectOf(a.tenant.organizationId, objectiveId);
    const lib = await this.listFootage(a);
    const footage = await this.footageMap(a.tenant.organizationId, (p?.ugc?.clips ?? []).map((c) => c.footageId), true);
    return { ...lib, clips: (p?.ugc?.clips ?? []).map((c) => ({ ...c, footage: footage.get(c.footageId) ? footageDto(footage.get(c.footageId)!) : null })), version: p?.version ?? 0, hasProject: Boolean(p), editable: p ? this.canEditProject(a, p) : true };
  }

  /** Saves the usable segments. Boundaries are checked against the real media duration; the originals are never touched. */
  async saveClips(req: Request, a: RemotionActor, objectiveId: string, clips: ClipSelection[], version: number) {
    const o = await this.videoObjective(a, objectiveId);
    if (!o.allowed.edit) throw Errors.forbidden('You cannot change this objective right now');
    const p = await this.ensureUgcProject(req, a, o);
    this.requireEditable(a, p);
    if (version !== p.version) throw Errors.conflict('The video changed. Reload and try again.');
    const footage = await this.footageMap(a.tenant.organizationId, [...new Set(clips.map((c) => c.footageId))]);
    const problems = clipProblems(clips, footage);
    if (problems.length) throw Errors.badRequest(problems.join(' '));
    const ugc: UgcData = { ...(p.ugc ?? { brief: null, clips: [], clipsUpdatedAt: null, composition: null }), clips, clipsUpdatedAt: new Date() };
    const probe = { ...p, ugc } as VideoProject;
    const qa = ugc.composition ? await this.qaOf(a, o, probe) : [];
    const set = p.ugc ? { 'ugc.clips': clips, 'ugc.clipsUpdatedAt': ugc.clipsUpdatedAt, qa } : { ugc, qa };
    const r = await VideoProjectModel.findOneAndUpdate({ _id: p._id, organizationId: p.organizationId, version: p.version }, { $set: set, $inc: { version: 1 } }, { returnDocument: 'after' }).lean<VideoProject>();
    if (!r) throw Errors.conflict('The video changed. Reload and try again.');
    const total = clips.reduce((n, c) => n + (c.endSec - c.startSec), 0);
    const output = { ...this.out(o, 'footage'), footage: { projectId: String(p._id), clips: clips.length, totalSeconds: Math.round(total * 10) / 10 } };
    if (this.stepDone(o, 'footage')) await this.objectives.saveStep(req, this.objActor(a), o.id, 'footage', { output });
    else await this.objectives.recordStepOutput(req, this.objActor(a), o.id, 'footage', { footage: output.footage }, { type: 'STEP_SAVED', text: `Selected ${clips.length} clip${clips.length === 1 ? '' : 's'}` }).catch(() => undefined);
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.UGC_FOOTAGE, resourceType: 'VideoProject', resourceId: p._id, metadata: { event: 'clips', clips: clips.length } });
    return this.footageStep(a, objectiveId);
  }

  // ── Composition ────────────────────────────────────────────────────────

  private async persistComposition(req: Request, a: RemotionActor, o: ObjectiveDto, p: VideoProject, scenes: UgcSceneRecord[], reason: string) {
    const draft = { ...p, ugc: { ...(p.ugc as UgcData), composition: { version: 0, scenes, updatedAt: new Date(), updatedBy: a.userId, versions: [] } } } as VideoProject;
    const qa = await this.qaOf(a, o, draft);
    const r = await saveComposition(a.tenant.organizationId, p, { scenes, reason, by: a.userId, qa });
    const total = scenes.reduce((n, s) => n + s.durationSec, 0);
    const composition = { projectId: String(p._id), scenes: scenes.length, totalSeconds: Math.round(total * 10) / 10, version: r.ugc!.composition!.version };
    const output = { ...this.out(o, 'composition'), composition };
    if (this.stepDone(o, 'composition')) await this.objectives.saveStep(req, this.objActor(a), o.id, 'composition', { output });
    else await this.objectives.recordStepOutput(req, this.objActor(a), o.id, 'composition', { composition }, { type: 'STEP_SAVED', text: reason }).catch(() => undefined);
    await this.syncLibrary(r);
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.UGC_COMPOSITION, resourceType: 'VideoProject', resourceId: p._id, metadata: { scenes: scenes.length, totalSeconds: composition.totalSeconds, reason } });
    return r;
  }

  /** Builds the first composition from the selected clips and the brief. An existing one is only replaced when asked. */
  async buildComposition(req: Request, a: RemotionActor, objectiveId: string, replace: boolean) {
    const o = await this.videoObjective(a, objectiveId);
    if (!o.allowed.edit) throw Errors.forbidden('You cannot change this objective right now');
    const p = await this.requireProject(a, objectiveId);
    this.requireEditable(a, p);
    if (!p.ugc?.clips.length) throw Errors.conflict('Select footage clips first.');
    if (p.ugc.composition && !replace) throw Errors.conflict('A composition already exists. Choose to replace it.');
    const scenes = defaultComposition(p.ugc, (p.ugc.brief?.brief ?? null) as unknown as UgcBriefInput | null, p.sopSnapshot as never);
    await this.persistComposition(req, a, o, p, scenes, replace ? 'Rebuilt the composition from the clips' : 'Built the composition from the clips');
    return this.project(a, objectiveId);
  }

  /** Saves the edited scenes: add, remove, reorder, retime, crop and text are one validated replacement. */
  async saveUgcScenes(req: Request, a: RemotionActor, objectiveId: string, scenes: UgcSceneInput[], version: number) {
    const o = await this.videoObjective(a, objectiveId);
    if (!o.allowed.edit) throw Errors.forbidden('You cannot change this objective right now');
    const p = await this.requireProject(a, objectiveId);
    this.requireEditable(a, p);
    if (version !== p.version) throw Errors.conflict('The video changed. Reload and try again.');
    const clips = p.ugc?.clips ?? [];
    const problems: string[] = [];
    if (new Set(scenes.map((s) => s.id)).size !== scenes.length) problems.push('Scene ids must be unique.');
    for (const s of scenes) {
      if (s.clipIndex !== null && s.clipIndex >= clips.length) problems.push(`Scene ${s.id} uses clip ${s.clipIndex + 1}, which is not selected.`);
      if (s.imageAssetId && !p.assets.some((x) => x.id === s.imageAssetId)) problems.push(`Scene ${s.id} uses an image that is not in this video's assets.`);
      if (s.kind === 'CREATOR' && s.clipIndex === null) problems.push(`Scene ${s.id} shows the creator but has no clip.`);
    }
    if (problems.length) throw Errors.badRequest(problems.join(' '));
    await this.persistComposition(req, a, o, p, scenes as unknown as UgcSceneRecord[], 'Edited the composition');
    return this.project(a, objectiveId);
  }

  async restoreComposition(req: Request, a: RemotionActor, objectiveId: string, number: number) {
    const o = await this.videoObjective(a, objectiveId);
    if (!o.allowed.edit) throw Errors.forbidden('You cannot change this objective right now');
    const p = await this.requireProject(a, objectiveId);
    this.requireEditable(a, p);
    const v = p.ugc?.composition?.versions.find((x) => x.number === number);
    if (!v) throw Errors.notFound('Composition version');
    await this.persistComposition(req, a, o, p, v.scenes, `Restored version ${number}`);
    return this.project(a, objectiveId);
  }

  // ── Production ─────────────────────────────────────────────────────────

  override async production(a: RemotionActor, objectiveId: string) {
    const o = await this.videoObjective(a, objectiveId);
    const p = await this.projectOf(a.tenant.organizationId, objectiveId);
    const composition = VIDEO_COMPOSITIONS[0];
    const ugcComposition = { id: 'UgcVideo', label: 'UGC creator video', aspect: '9:16', description: 'Creator footage in a circular frame with text, graphics, captions and an end card, in the organization SOP format. The creator’s own audio is kept.', sceneKinds: ['CREATOR', 'GRAPHIC', 'END_CARD'] };
    void composition;
    const checks: Array<{ id: string; label: string; ok: boolean; severity: 'BLOCKER' | 'WARNING'; detail: string }> = [];
    if (p?.ugc) {
      const qa = await this.qaOf(a, o, p);
      for (const q of qa) checks.push({ id: `qa-${q.rule}`, label: q.rule, ok: q.passed, severity: q.severity, detail: q.detail });
      const footage = await this.footageMap(a.tenant.organizationId, [...new Set(p.ugc.clips.map((c) => c.footageId))]);
      const bytes = [...footage.values()].reduce((n, f) => n + f.sizeBytes, 0);
      checks.push({ id: 'footage-size', label: 'Footage fits one render', ok: bytes <= MAX_RENDER_FOOTAGE_BYTES, severity: 'BLOCKER', detail: `${Math.round(bytes / 1_048_576)} MB of source footage (limit ${Math.round(MAX_RENDER_FOOTAGE_BYTES / 1_048_576)} MB per render).` });
      checks.push({ id: 'composition-supported', label: `Scenes are supported by ${ugcComposition.label}`, ok: (p.ugc.composition?.scenes ?? []).every((s) => ugcComposition.sceneKinds.includes(s.kind)), severity: 'BLOCKER', detail: 'Every scene kind is supported.' });
    }
    const dto = p ? await this.video.dto(this.aiActor(a), (await this.video.find(this.aiActor(a), String(p._id))) as VideoProject) : null;
    const canRender = Boolean(p?.ugc?.composition) && !checks.some((c) => !c.ok && c.severity === 'BLOCKER') && Boolean(dto?.allowed.render);
    return {
      composition: ugcComposition, compositions: [{ id: ugcComposition.id, label: ugcComposition.label, aspect: ugcComposition.aspect }],
      format: p?.sopSnapshot ? { width: p.sopSnapshot.format.width, height: p.sopSnapshot.format.height, fps: p.sopSnapshot.format.fps, source: 'The organization SOP. It cannot be changed per video.' } : null,
      checks, canRender, capability: dto?.capabilities.rendering ?? { available: false, reason: 'Create the video first.' }, renders: dto?.renders ?? [], status: dto?.status ?? null,
      monthlyLimit: this.ctx.config.media.monthlyRenderLimit, notApplied: NOT_APPLIED_TO_UGC,
    };
  }

  override async render(req: Request, a: RemotionActor, objectiveId: string, version: number) {
    const o = await this.videoObjective(a, objectiveId);
    const p = await this.requireProject(a, objectiveId);
    // Stored checks are what the render gate reads, so refresh them against the footage as it is now.
    if (p.ugc?.composition) {
      const qa = await this.qaOf(a, o, p);
      await VideoProjectModel.updateOne({ _id: p._id, organizationId: p.organizationId }, { $set: { qa } });
    }
    return super.render(req, a, objectiveId, version);
  }

  protected override async guardApproval(objectiveId: string, actor: Parameters<RemotionService['guardApproval']>[1]) {
    await super.guardApproval(objectiveId, actor);
    const p = await this.projectOf(actor.tenant.organizationId, objectiveId);
    if (!p?.ugc) return;
    const o = await this.objectives.get(actor, objectiveId);
    const blockers = blockersOf(await this.qaOf(actor, o, p));
    if (blockers.length) throw Errors.badRequest(`Fix the SOP blockers before approving: ${blockers.map((b) => b.rule).join('; ')}.`);
  }

  // ── Exports ────────────────────────────────────────────────────────────

  override async export(req: Request, a: RemotionActor, objectiveId: string, kind: 'package' | 'script' | 'storyboard') {
    const o = await this.videoObjective(a, objectiveId);
    this.assertContent(a, P.CONTENT_READ);
    const p = await this.requireProject(a, objectiveId);
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.REMOTION_EXPORT, resourceType: 'VideoProject', resourceId: p._id, metadata: { kind, ugc: true } });
    const slug = o.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 50) || 'ugc-video';
    const draft = p.status === 'APPROVED' ? '' : '-draft';
    const brief = p.ugc?.brief?.brief as unknown as UgcBriefInput | undefined;
    if (kind === 'script') {
      // The creator brief, as shareable Markdown for the creator.
      const L = (title: string, rows: Array<[string, string | string[]]>) => [`## ${title}`, '', ...rows.filter(([, v]) => (Array.isArray(v) ? v.length : v)).flatMap(([k, v]) => (Array.isArray(v) ? [`**${k}**`, ...v.map((x) => `- ${x}`), ''] : [`**${k}:** ${v}`, ''])), ''];
      const b = brief;
      const lines = [`# Creator brief: ${p.title}`, '', ...(b ? [
        ...L('Campaign context', [['Campaign', b.context.campaignName], ['Objective', b.context.objective], ['Audience', b.context.audience], ['Location', b.context.location], ['Student segment', b.context.segment], ['Platform', b.context.platform], ['Intended duration', `${b.context.durationSec} seconds`]]),
        ...L('Creator direction', [['Creator style', b.direction.creatorStyle], ['Delivery', b.direction.deliveryStyle], ['Tone', b.direction.tone], ['Camera framing', b.direction.framing], ['Lighting', b.direction.lighting], ['Background', b.direction.background], ['Orientation', b.direction.orientation.toLowerCase()], ['Clothing', b.direction.wardrobe], ['Audio', b.direction.audio]]),
        ...L('Script guidance', [['Opening hook', b.script.hook], ['Talking points', b.script.talkingPoints], ['Required facts', b.script.requiredFacts.map((f) => `${f.fact}${f.sourceIds.length ? ` (${f.sourceIds.join(', ')})` : ''}`)], ['Key message', b.script.keyMessage], ['Call to action', b.script.cta], ['Talking-head script (optional)', b.script.talkingHeadScript], ['Delivery', b.script.delivery]]),
        ...L('Recording instructions', [['Orientation', b.recording.orientation.toLowerCase()], ['Resolution', b.recording.resolution], ['Frame rate', b.recording.frameRate], ['Audio quality', b.recording.audioQuality], ['Length', b.recording.length], ['Takes', b.recording.takes], ['File format', b.recording.fileFormat], ['Framing', b.recording.framingNotes]]),
        ...L('Restrictions', [['Do not claim', b.restrictions.unsupportedClaims], ['Brand', b.restrictions.brandRestrictions], ['SOP', b.restrictions.sopRestrictions], ['Required disclaimers', b.restrictions.disclaimers]]),
      ] : ['No brief has been written yet.'])];
      return { filename: `${slug}-creator-brief${draft}.md`, contentType: 'text/markdown', content: lines.join(String.fromCharCode(10)) };
    }
    const scenes = p.ugc?.composition?.scenes ?? [];
    if (kind === 'storyboard') {
      const lines = [`# Composition: ${p.title}`, '', ...scenes.flatMap((s, i) => [`## Scene ${i + 1}: ${s.kind.toLowerCase().replace('_', ' ')} · ${s.durationSec} s`, '', `- Headline: ${s.headline || '—'}`, `- Text: ${s.body || '—'}`, `- Key points: ${s.keyPoints.join('; ') || '—'}`, `- Caption: ${s.caption || '—'}`, `- CTA: ${s.cta || '—'}`, ...(s.clipIndex !== null ? [`- Clip ${s.clipIndex + 1}, circle ${s.crop.size}% wide, zoom ${s.crop.zoom}, position ${s.crop.x}/${s.crop.y}, audio ${s.muted ? 'muted' : `volume ${s.volume}`}`] : []), `- Background / graphic: ${s.background} / ${s.graphic}`, `- Animation: in ${s.entry}, out ${s.exit}, text ${s.textAnimation}, transition ${s.transition}`, ''])];
      return { filename: `${slug}-composition${draft}.md`, contentType: 'text/markdown', content: lines.join(String.fromCharCode(10)) };
    }
    const footage = await this.footageMap(a.tenant.organizationId, (p.ugc?.clips ?? []).map((c) => c.footageId), true);
    const pkg = { title: p.title, status: p.status, objective: p.objective, audience: p.audience, strategy: this.strategyOf(o), brief, clips: (p.ugc?.clips ?? []).map((c) => ({ ...c, fileName: footage.get(c.footageId)?.fileName ?? null, durationInSeconds: footage.get(c.footageId)?.meta.durationInSeconds ?? null })), composition: scenes, qa: p.qa, renders: p.renders.map((r, i) => ({ index: i, status: r.status, meta: r.meta })), publicationPrep: p.publicationPrep, publications: p.publications.map((x) => ({ destination: x.destination, url: x.url, publishedAt: x.publishedAt })) };
    return { filename: `${slug}-production-package${draft}.json`, contentType: 'application/json', content: JSON.stringify(pkg, null, 2) };
  }

  /** Words of every text a viewer can read, for the reviewer's quick scan. */
  async copyDeck(a: RemotionActor, objectiveId: string) {
    await this.videoObjective(a, objectiveId);
    const p = await this.requireProject(a, objectiveId);
    return { scenes: (p.ugc?.composition?.scenes ?? []).map((s) => ({ id: s.id, text: sceneText(s) })) };
  }
}

export type { EvidenceItem };
void evidenceItems;
