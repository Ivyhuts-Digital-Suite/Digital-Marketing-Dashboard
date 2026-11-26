import type { Request } from 'express';
import { Types } from 'mongoose';
import {
  AUDIT_ACTIONS,
  composeLinkedInText,
  defaultSlideDesigns,
  LINKEDIN_AI_ACTION_LABELS,
  LINKEDIN_CAROUSEL_SIZE,
  LINKEDIN_FORMAT_LABELS,
  LINKEDIN_LIMITS,
  OBJECTIVE_TYPE_DEFS,
  PERMISSIONS,
  PLATFORM_RULES,
  RESEARCH_TYPE_DEFS,
  validateLinkedInPost,
  type LinkedInCheck,
  type LinkedInExportFormat,
  type LinkedInPostFormat,
  type LinkedInSlideDesign,
  type ResearchKind,
} from '@mp/shared';
import type { ObjectiveDto } from '@mp/types';
import type { LinkedInAiEditInput, LinkedInDesignInput, LinkedInMeasurementEntryInput, LinkedInOpportunityListQuery, LinkedInPublicationInput, LinkedInStrategyInput, LinkedInTargetInput } from '@mp/validators';
import type { AppContext } from '../../app-context';
import { AppError, Errors } from '../../lib/errors';
import { paginationMeta } from '../../lib/http';
import type { AiModule } from '../ai/ai.routes';
import { AiTaskModel } from '../ai/models/runtime.models';
import { startStrategyTask, strategyTaskStatus } from '../objectives/strategy-task';
import { has, type AiActor } from '../ai/runtime/tenant';
import { BlogAiSuggestionModel, type BlogAiSuggestion } from '../blogs/models';
import { buildEvidencePack, type EvidencePack } from '../blogs/pack';
import { crmViewer } from '../crm/access';
import { ContentContextBuilder } from '../content-studio/context';
import { ContentStudioService } from '../content-studio/content.service';
import { ContentAssetModel, ContentItemModel, ContentReviewModel, type ContentItem } from '../content-studio/models';
import { attachOpportunityToStep } from '../objectives/attach-opportunity';
import { ObjectiveService, type Actor as ObjectiveActor } from '../objectives/objective.service';
import { sopOf } from '../remotion/agent';
import { ResearchService, type ResearchActor } from '../research/research.service';
import { IntegrationHealthService } from '../settings/integration-health';
import { UserModel } from '../users/user.model';
import { rendererDir } from '../video/renderer';
import { linkedinEditInputSchema, linkedinStrategyInputSchema, sourceTextOf } from './agent';
import { buildPdf, buildZip, createProcessStillsRenderer, jpegInfo, type SlidePageProps, type StillsRenderer } from './carousel';
import { LinkedInOpportunityModel, type LinkedInOpportunity } from './models';
import { LinkedInOpportunityGenerator } from './opportunities';

const P = PERMISSIONS;
const iso = (d: Date | null | undefined) => (d ? new Date(d).toISOString() : null);
const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const NUMBER = /\d[\d.,]*\s?%?/g;
const digits = (s: string) => new Set((s.match(NUMBER) ?? []).map((n) => n.replace(/[^\d.]/g, '').replace(/[.,]$/, '')).filter((n) => n.length >= 2 || n.includes('.')));
const DEFAULT_BRAND = { name: '', primary: '#1f4e8c', secondary: '#f0b429', text: '#14213d', background: '#f8fafc', fontFamily: 'Arial, Helvetica, sans-serif' };
const EXPORT_TIMEOUT_MS = 5 * 60_000;

export type LinkedInActor = ResearchActor;

/** Test seam: replaces the page renderer (tests never launch a browser). Pass undefined to restore the default. */
let stillsOverride: StillsRenderer | null | undefined;
export const setStillsRenderer = (r: StillsRenderer | null | undefined) => {
  stillsOverride = r;
};
type Body = { hook: string; caption: string; cta: string; hashtags: string[]; slides: Array<{ title: string; text: string; visual: string }>; imagePrompt?: string };
type DesignRecord = { version: number; slides: LinkedInSlideDesign[]; updatedAt: string };

/** Compact copy of an opportunity kept on the objective's step (the full record stays in its own collection). */
function compact(o: LinkedInOpportunity) {
  return {
    id: String(o._id), title: o.title, topic: o.topic, themeId: o.themeId, source: o.source, format: o.format, purpose: o.purpose, country: o.country, city: o.city, university: o.university, audience: o.audience, segment: o.segment,
    intake: o.intake, angle: o.angle, rationale: o.rationale, competitorGap: o.competitorGap, ivyhutsRelevance: o.ivyhutsRelevance, evidence: o.evidence.slice(0, 6), libraryOverlap: o.libraryOverlap, previousObjectives: o.previousObjectives,
    researchSessionIds: o.researchSessionIds, support: o.support, unavailable: o.unavailable.slice(0, 6), generatedAt: iso(o.generatedAt),
  };
}
type Compact = ReturnType<typeof compact>;

export function opportunityDto(o: LinkedInOpportunity) {
  return { ...compact(o), status: o.status, objectiveId: o.objectiveId ? String(o.objectiveId) : null, supportScore: o.supportScore, batchId: o.batchId, target: o.target, evidence: o.evidence };
}

/**
 * The LinkedIn objective service. A LinkedIn post is a Content Studio item (one record, shared with the
 * Content Library): its text, carousel slides, versions, images, review log, schedule and publication record
 * all live there. The objective adds the market, opportunity, research, strategy, carousel design and export,
 * platform checks and the bridge to the Phase 2 review. Nothing here publishes to LinkedIn: no integration
 * exists, and publication is only ever recorded by a person.
 */
export class LinkedInService {
  readonly research: ResearchService;
  readonly content: ContentStudioService;
  readonly objectives: ObjectiveService;
  private readonly generator: LinkedInOpportunityGenerator;
  private static listening = false;
  private static exporting = new Set<string>();
  private readonly stills: StillsRenderer | null;

  constructor(private readonly ctx: AppContext, private readonly ai: AiModule, options: { stills?: StillsRenderer | null } = {}) {
    this.research = new ResearchService(ctx, ai);
    this.content = new ContentStudioService(ctx, ai);
    this.objectives = new ObjectiveService(ctx);
    this.generator = new LinkedInOpportunityGenerator(this.research);
    const dir = rendererDir(ctx.config.media.videoRendererDir);
    this.stills = options.stills !== undefined ? options.stills : dir ? createProcessStillsRenderer(dir) : null;
    if (!LinkedInService.listening) {
      LinkedInService.listening = true;
      // Approval needs the platform blockers cleared, whoever decides it.
      ObjectiveService.approvalGuards.push(async (e) => {
        if (e.type !== 'LINKEDIN_CONTENT' || e.subject.kind !== 'DELIVERABLE') return;
        const item = await ContentItemModel.findOne({ organizationId: e.actor.tenant.organizationId, 'objectiveLink.objectiveId': new Types.ObjectId(e.objectiveId), archivedAt: null }).lean<ContentItem>();
        if (!item) return;
        const blockers = (await this.checksFor(e.actor.tenant.organizationId, item, null)).checks.filter((c) => !c.ok && c.severity === 'BLOCKER');
        if (blockers.length) throw Errors.conflict(`The post cannot be approved yet: ${blockers.map((b) => b.label).join('; ')}.`);
      });
      ObjectiveService.reviewListeners.push(async (e) => {
        if (e.type !== 'LINKEDIN_CONTENT' || e.subject.kind !== 'DELIVERABLE') return;
        await this.onReview(e.objectiveId, e.outcome, e.comment, e.actor);
      });
    }
  }

  // ── Actors and guards ──────────────────────────────────────────────────

  private aiActor = (a: LinkedInActor): AiActor => ({ tenant: a.tenant, viewer: crmViewer(a.tenant, a.userId), userId: a.userId });
  private objActor = (a: LinkedInActor): ObjectiveActor => ({ tenant: a.tenant, userId: a.userId });
  private assertContent(a: LinkedInActor, p: (typeof P)[keyof typeof P]) {
    if (!has(a.tenant, p)) throw Errors.forbidden('You do not have permission for this');
  }

  private async liObjective(a: LinkedInActor, id: string): Promise<ObjectiveDto> {
    this.assertContent(a, OBJECTIVE_TYPE_DEFS.LINKEDIN_CONTENT.permissions.read);
    const o = await this.objectives.get(this.objActor(a), id);
    if (o.type !== 'LINKEDIN_CONTENT') throw Errors.notFound('LinkedIn objective');
    return o;
  }
  private out = (o: ObjectiveDto, step: string) => (o.steps.find((s) => s.id === step)?.output ?? {}) as Record<string, unknown>;
  private requireEdit(o: ObjectiveDto) {
    if (!o.allowed.edit) throw Errors.forbidden('You cannot change this objective right now');
  }

  private async itemOf(a: LinkedInActor, objectiveId: string): Promise<ContentItem | null> {
    return ContentItemModel.findOne({ organizationId: a.tenant.organizationId, 'objectiveLink.objectiveId': new Types.ObjectId(objectiveId), archivedAt: null }).lean<ContentItem>();
  }
  private async requireItem(a: LinkedInActor, objectiveId: string): Promise<ContentItem> {
    const item = await this.itemOf(a, objectiveId);
    if (!item) throw Errors.conflict('Create the post first.');
    return item;
  }
  private bodyOf(item: ContentItem): Body {
    const b = item.body as Record<string, unknown>;
    return { hook: String(b.hook ?? ''), caption: String(b.caption ?? ''), cta: String(b.cta ?? ''), hashtags: ((b.hashtags as string[] | undefined) ?? []).map(String), slides: ((b.slides as Body['slides'] | undefined) ?? []).map((s) => ({ title: String(s.title ?? ''), text: String(s.text ?? ''), visual: String(s.visual ?? '') })), imagePrompt: String(b.imagePrompt ?? '') };
  }

  // ── Opportunities ──────────────────────────────────────────────────────

  async generateOpportunities(req: Request, a: LinkedInActor, target: LinkedInTargetInput) {
    this.assertContent(a, P.CONTENT_CREATE);
    const docs = await this.generator.generate(a.tenant.organizationId, a.userId, { countries: target.countries, cities: target.cities, universities: target.universities, intake: target.intake ?? null, context: target.context ?? null, repurpose: target.repurpose });
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.LINKEDIN_OPPORTUNITIES, resourceType: 'LinkedInOpportunity', resourceId: docs[0]?._id ?? new Types.ObjectId(), metadata: { count: docs.length, repurposed: docs.filter((d) => d.source.kind !== 'THEME').length, places: target.countries.length + target.cities.length + target.universities.length } });
    return { batchId: docs[0]?.batchId ?? null, items: docs.map(opportunityDto) };
  }

  async listOpportunities(a: LinkedInActor, q: LinkedInOpportunityListQuery) {
    this.assertContent(a, OBJECTIVE_TYPE_DEFS.LINKEDIN_CONTENT.permissions.read);
    const org = a.tenant.organizationId;
    const batches = await LinkedInOpportunityModel.aggregate<{ _id: string; at: Date; n: number; target: LinkedInOpportunity['target'] }>([{ $match: { organizationId: org } }, { $group: { _id: '$batchId', at: { $max: '$generatedAt' }, n: { $sum: 1 }, target: { $first: '$target' } } }, { $sort: { at: -1 } }, { $limit: 10 }]);
    const batchId = q.batchId ?? batches[0]?._id;
    const filter: Record<string, unknown> = { organizationId: org, ...(batchId && { batchId }) };
    if (q.country) filter.country = { $regex: `^${escapeRegex(q.country)}$`, $options: 'i' };
    if (q.city) filter.city = { $regex: `^${escapeRegex(q.city)}$`, $options: 'i' };
    filter.status = q.status ?? { $ne: 'DISMISSED' };
    if (q.support) filter.support = q.support;
    if (q.format) filter.format = q.format;
    if (q.source) filter['source.kind'] = q.source;
    if (q.q) filter.$or = [{ title: { $regex: escapeRegex(q.q), $options: 'i' } }, { topic: { $regex: escapeRegex(q.q), $options: 'i' } }];
    const sort: Record<string, 1 | -1> = q.sort === 'title' ? { title: 1 } : q.sort === 'newest' ? { generatedAt: -1 } : { supportScore: -1, title: 1 };
    const [rows, total] = await Promise.all([LinkedInOpportunityModel.find(filter).sort(sort).skip((q.page - 1) * q.limit).limit(q.limit).lean<LinkedInOpportunity[]>(), LinkedInOpportunityModel.countDocuments(filter)]);
    return { items: rows.map(opportunityDto), meta: { pagination: paginationMeta(q.page, q.limit, total) }, batchId: batchId ?? null, batches: batches.map((b) => ({ id: b._id, generatedAt: iso(b.at)!, count: b.n, target: b.target })) };
  }

  private async opportunity(a: LinkedInActor, id: string): Promise<LinkedInOpportunity> {
    this.assertContent(a, OBJECTIVE_TYPE_DEFS.LINKEDIN_CONTENT.permissions.read);
    const o = await LinkedInOpportunityModel.findOne({ _id: id, organizationId: a.tenant.organizationId }).lean<LinkedInOpportunity>();
    if (!o) throw Errors.notFound('Opportunity');
    return o;
  }

  async setOpportunityStatus(a: LinkedInActor, id: string, status: LinkedInOpportunity['status']) {
    const o = await this.opportunity(a, id);
    this.assertContent(a, P.CONTENT_CREATE);
    const u = await LinkedInOpportunityModel.findOneAndUpdate({ _id: o._id, organizationId: a.tenant.organizationId }, { $set: { status } }, { returnDocument: 'after' }).lean<LinkedInOpportunity>();
    return opportunityDto(u!);
  }

  /** Puts the opportunity on an existing LinkedIn objective's first step (the selection the rest of the workflow uses). */
  async attachOpportunity(req: Request, a: LinkedInActor, opportunityId: string, objectiveId: string) {
    const o = await this.opportunity(a, opportunityId);
    const obj = await this.liObjective(a, objectiveId);
    this.requireEdit(obj);
    const dto = await attachOpportunityToStep(this.objectives, req, this.objActor(a), obj, { target: o.target, output: { opportunity: compact(o), opportunityId: String(o._id), selectedAt: new Date().toISOString() }, label: `LinkedIn opportunity: ${o.title}`, note: `${o.rationale}` });
    await LinkedInOpportunityModel.updateOne({ _id: o._id, organizationId: a.tenant.organizationId }, { $set: { status: 'SAVED', objectiveId: new Types.ObjectId(objectiveId) } });
    return dto;
  }

  async createObjectiveFromOpportunity(req: Request, a: LinkedInActor, opportunityId: string) {
    const o = await this.opportunity(a, opportunityId);
    const created = await this.objectives.create(req, this.objActor(a), { type: 'LINKEDIN_CONTENT', title: o.title.slice(0, 160), description: o.rationale.slice(0, 400) });
    return this.attachOpportunity(req, a, opportunityId, created.id);
  }

  /** Existing LinkedIn items that already cover a topic in a place (so a new post differentiates instead of repeating). */
  async libraryOverlap(a: LinkedInActor, q: string, place?: string) {
    this.assertContent(a, P.CONTENT_READ);
    const terms = q.toLowerCase().split(/\s+/).filter((t) => t.length > 2).slice(0, 5);
    const and: Array<Record<string, unknown>> = terms.map((t) => ({ searchText: { $regex: escapeRegex(t) } }));
    if (place) and.push({ searchText: { $regex: escapeRegex(place.toLowerCase()) } });
    const rows = await ContentItemModel.find({ organizationId: a.tenant.organizationId, platform: 'LINKEDIN', archivedAt: null, ...(and.length && { $and: and }) }, { title: 1, status: 1, publication: 1, updatedAt: 1 }).sort({ updatedAt: -1 }).limit(10).lean<ContentItem[]>();
    return { items: rows.map((r) => ({ contentId: String(r._id), title: r.title, status: r.status, publishedUrl: r.publication?.url ?? null, updatedAt: iso(r.updatedAt) })) };
  }

  // ── Research ───────────────────────────────────────────────────────────

  /**
   * Starts the research a LinkedIn post needs for its opportunity: the place, the audience, competitor content and
   * (where the topic depends on it) intake. Each session is linked to the Research step and attached as evidence.
   * Research that cannot run (no provider) is reported, never faked. There is no live LinkedIn access.
   */
  async startResearch(req: Request, a: LinkedInActor, objectiveId: string) {
    const o = await this.liObjective(a, objectiveId);
    this.requireEdit(o);
    const opp = this.out(o, 'opportunity').opportunity as Compact | undefined;
    if (!opp) throw Errors.conflict('Select an opportunity first.');
    const availability = await this.research.availability(a);
    const place = opp.university ?? opp.city ?? opp.country ?? '';
    const kind: ResearchKind = opp.university ? 'UNIVERSITY_MARKET' : opp.city ? 'CITY' : 'COUNTRY';
    const wanted: Array<{ type: ResearchKind; title: string; context: Record<string, unknown> }> = [
      { type: kind, title: `${RESEARCH_TYPE_DEFS[kind].label}: ${place}`, context: { country: opp.country ?? undefined, city: opp.city ?? undefined, university: opp.university ?? undefined, topic: opp.topic } },
      { type: 'AUDIENCE', title: `Audience: ${opp.audience}`.slice(0, 160), context: { topic: `${opp.audience} (${place})`.slice(0, 200), country: opp.country ?? undefined, city: opp.city ?? undefined } },
      { type: 'COMPETITOR_CONTENT', title: `Competitor content: ${opp.topic} (${place})`.slice(0, 160), context: { topic: `${opp.topic} ${place}`.trim(), country: opp.country ?? undefined, city: opp.city ?? undefined } },
    ];
    if (opp.intake && (opp.country || opp.university)) wanted.push({ type: 'INTAKE', title: `Intake: ${opp.university ?? opp.country}`, context: { country: opp.country ?? undefined, university: opp.university ?? undefined } });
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
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.LINKEDIN_RESEARCH, resourceType: 'ObjectiveInstance', resourceId: new Types.ObjectId(objectiveId), metadata: { started: started.length, skipped: skipped.length } });
    return { started, skipped };
  }

  // ── Strategy ───────────────────────────────────────────────────────────

  async generateStrategy(req: Request, a: LinkedInActor, objectiveId: string, section?: string) {
    const o = await this.liObjective(a, objectiveId);
    this.requireEdit(o);
    if (!this.out(o, 'opportunity').opportunity) throw Errors.conflict('Select an opportunity first.');
    const current = this.out(o, 'strategy').strategy;
    if (section && !current) throw Errors.conflict('Create the strategy first; sections can be regenerated after that.');
    const meta = this.out(o, 'strategy').strategyMeta as { status?: string } | undefined;
    if (meta?.status === 'PENDING') throw Errors.conflict('A strategy is already being generated.');
    const availability = await this.ai.orchestrator.availability(a.tenant.organizationId, 'content', 'LINKEDIN_STRATEGY');
    if (!availability.ok) throw new AppError(409, 'CONFLICT', availability.reason ?? 'No AI provider is available.');
    const task = await startStrategyTask(this.objectives, req, this.objActor(a), objectiveId, this.out(o, 'strategy'), { section: section ?? null }, () =>
      this.ai.orchestrator.submit(req, this.aiActor(a), 'LINKEDIN_STRATEGY', linkedinStrategyInputSchema.parse({ objectiveId, ...(section && { section }), requestId: new Types.ObjectId().toString() })));
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.LINKEDIN_STRATEGY, resourceType: 'ObjectiveInstance', resourceId: new Types.ObjectId(objectiveId), metadata: { taskId: String(task._id), section: section ?? null } });
    return { taskId: String(task._id) };
  }

  /** Reports the strategy task; if it failed after being queued, records that on the step so the page stops waiting. */
  async strategyStatus(a: LinkedInActor, objectiveId: string) {
    const o = await this.liObjective(a, objectiveId);
    return strategyTaskStatus(this.objectives, this.objActor(a), o, 'LINKEDIN_STRATEGY');
  }

  async strategyView(a: LinkedInActor, objectiveId: string) {
    const o = await this.liObjective(a, objectiveId);
    const out = this.out(o, 'strategy');
    const versions = ((out.strategyVersions as Array<{ number: number; at: string; reason: string; source: string }> | undefined) ?? []).map((v) => ({ number: v.number, at: v.at, reason: v.reason, source: v.source })).reverse();
    const sessions = await this.research.list(a, { objectiveId, page: 1, limit: 20 } as never).catch(() => ({ items: [] as Array<{ id: string; title: string; status: string }> }));
    return { strategy: (out.strategy ?? null) as Record<string, unknown> | null, versions, meta: (out.strategyMeta ?? null) as Record<string, unknown> | null, editable: o.allowed.edit, hasOpportunity: Boolean(this.out(o, 'opportunity').opportunity), research: sessions.items.map((s) => ({ id: s.id, title: s.title, status: s.status })) };
  }

  /** Completes the registration of a post whose creation stopped part way: the deliverable, then the step. */
  private async ensurePostRegistered(req: Request, a: LinkedInActor, o: ObjectiveDto, contentId: string, title: string) {
    if (!o.deliverables.some((d) => d.stepId === 'creation' && d.ref?.refId === contentId)) {
      await this.objectives.addDeliverable(req, this.objActor(a), o.id, { kind: 'POST', title: title.slice(0, 200), stepId: 'creation', model: 'ContentItem', refId: contentId } as never);
    }
    if (this.out(o, 'creation').contentId !== contentId) {
      await this.objectives.saveStep(req, this.objActor(a), o.id, 'creation', { output: { ...this.out(o, 'creation'), contentId, createdAt: new Date().toISOString() }, material: false });
    }
  }

  private async commitStrategy(req: Request, a: LinkedInActor, o: ObjectiveDto, strategy: Record<string, unknown>, reason: string, source: string) {
    const out = this.out(o, 'strategy');
    const prev = (out.strategyVersions as Array<Record<string, unknown>> | undefined) ?? [];
    const number = (((out.strategy as { version?: number } | undefined)?.version) ?? 0) + 1;
    const next = { ...strategy, version: number, source, updatedAt: new Date().toISOString() };
    if (!o.deliverables.some((d) => d.stepId === 'strategy')) await this.objectives.addDeliverable(req, this.objActor(a), o.id, { kind: 'OTHER', title: 'LinkedIn strategy', stepId: 'strategy' } as never);
    return this.objectives.saveStep(req, this.objActor(a), o.id, 'strategy', { output: { ...out, strategy: next, strategyVersions: [...prev, { number, at: next.updatedAt, reason, source, strategy: next }].slice(-LINKEDIN_LIMITS.strategyVersions) } });
  }

  async saveStrategy(req: Request, a: LinkedInActor, objectiveId: string, strategy: LinkedInStrategyInput, version: number) {
    const o = await this.liObjective(a, objectiveId);
    this.requireEdit(o);
    const cur = this.out(o, 'strategy').strategy as (Record<string, unknown> & { version?: number; source?: string }) | undefined;
    if ((cur?.version ?? 0) !== version) throw Errors.conflict('The strategy changed. Reload and try again.');
    const kept = { evidence: cur?.evidence ?? [], generatedAt: cur?.generatedAt ?? null };
    return this.commitStrategy(req, a, o, { ...kept, ...strategy }, cur ? 'Edited by a person' : 'Written by hand', cur?.source === 'ai' || cur?.source === 'ai-edited' ? 'ai-edited' : 'manual');
  }

  async restoreStrategy(req: Request, a: LinkedInActor, objectiveId: string, versionNumber: number) {
    const o = await this.liObjective(a, objectiveId);
    this.requireEdit(o);
    const v = ((this.out(o, 'strategy').strategyVersions as Array<{ number: number; strategy: Record<string, unknown> }> | undefined) ?? []).find((x) => x.number === versionNumber);
    if (!v) throw Errors.notFound('Strategy version');
    return this.commitStrategy(req, a, o, { ...v.strategy }, `Restored version ${versionNumber}`, 'restored');
  }

  // ── Creating the post ──────────────────────────────────────────────────

  /** Creates (once) the Content Studio post for this objective and registers it as the deliverable. */
  async createDraft(req: Request, a: LinkedInActor, objectiveId: string, mode: 'ai' | 'blank', format?: LinkedInPostFormat) {
    this.assertContent(a, P.CONTENT_CREATE);
    const o = await this.liObjective(a, objectiveId);
    this.requireEdit(o);
    const existing = await this.itemOf(a, objectiveId);
    if (existing) {
      await this.ensurePostRegistered(req, a, o, String(existing._id), existing.title);
      return { contentId: String(existing._id), taskId: null, existing: true };
    }
    const opp = this.out(o, 'opportunity').opportunity as Compact | undefined;
    const strategy = this.out(o, 'strategy').strategy as Record<string, unknown> | undefined;
    if (!opp) throw Errors.conflict('Select an opportunity first.');
    if (mode === 'ai' && !strategy) throw Errors.conflict('Create the strategy first, or start from a blank draft.');
    const chosen = (format ?? (strategy?.format as LinkedInPostFormat | undefined) ?? opp.format ?? 'TEXT_POST') as LinkedInPostFormat;
    const actor = this.aiActor(a);
    const sessions = await this.research.list(a, { objectiveId, page: 1, limit: 20 } as never).catch(() => ({ items: [] as Array<{ id: string }> }));
    const src = opp.source?.contentId ? await sourceTextOf(a.tenant.organizationId, opp.source.contentId) : null;
    const title = String(opp.title).slice(0, 200);
    let contentId: string;
    let taskId: string | null = null;
    if (mode === 'ai') {
      const input = {
        platform: 'LINKEDIN' as const, format: chosen, purpose: (opp.purpose ?? 'EDUCATIONAL') as 'EDUCATIONAL', topic: String(strategy?.keyMessage ?? strategy?.angle ?? opp.topic).slice(0, 300),
        objective: String(strategy?.marketingObjective ?? opp.rationale).slice(0, 300), audience: String(strategy?.audience ?? opp.audience).slice(0, 300), tone: strategy?.tone ? String(strategy.tone).slice(0, 200) : undefined,
        language: 'en', length: chosen === 'CAROUSEL' ? ('MEDIUM' as const) : ('MEDIUM' as const), cta: strategy?.cta ? String(strategy.cta).slice(0, 200) : undefined, title,
        researchSessionIds: sessions.items.map((s) => s.id).slice(0, 6), clientRequestId: `linkedin-${objectiveId}`,
        ...(src && { reference: `[Existing ${src.kind.toLowerCase()} "${src.title}". Write a NEW LinkedIn-native post from its facts; do not copy its sentences or structure.]\n${src.text}`.slice(0, 7900) }),
      };
      const res = await this.content.generate(req, actor, 'SOCIAL', input as never);
      contentId = res.item.id;
      taskId = res.taskId;
    } else {
      const doc = await this.content.createManual(req, actor, { type: 'SOCIAL', platform: 'LINKEDIN', format: chosen, purpose: (opp.purpose ?? 'EDUCATIONAL') as 'EDUCATIONAL', title, tags: ['linkedin'], language: 'en', objective: String(strategy?.marketingObjective ?? opp.rationale).slice(0, 500), audience: String(strategy?.audience ?? opp.audience).slice(0, 500) } as never);
      contentId = String((doc as { _id: Types.ObjectId })._id);
    }
    const repurposedFrom = src && opp.source?.contentId ? { contentId: opp.source.contentId, kind: opp.source.kind, title: src.title } : null;
    await ContentItemModel.updateOne({ _id: contentId, organizationId: a.tenant.organizationId }, { $set: { objectiveLink: { objectiveId: new Types.ObjectId(objectiveId), stepId: 'creation' }, ...(repurposedFrom && { 'inputs.repurposedFrom': repurposedFrom }) } });
    await this.objectives.addDeliverable(req, this.objActor(a), objectiveId, { kind: 'POST', title, stepId: 'creation', model: 'ContentItem', refId: contentId } as never);
    await this.objectives.saveStep(req, this.objActor(a), objectiveId, 'creation', { output: { ...this.out(o, 'creation'), contentId, createdAt: new Date().toISOString(), mode, format: chosen, repurposedFrom }, material: false });
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.LINKEDIN_DRAFT, resourceType: 'ContentItem', resourceId: new Types.ObjectId(contentId), metadata: { mode, objectiveId, format: chosen, repurposed: Boolean(repurposedFrom) } });
    return { contentId, taskId, existing: false };
  }

  /** The platform checks for a post: LinkedIn limits, brand phrases, figures that the research does not support, and (for repurposed posts) copying. */
  private async checksFor(org: Types.ObjectId, item: ContentItem, pack: EvidencePack | null): Promise<{ checks: LinkedInCheck[]; blockers: number; warnings: number }> {
    const b = this.bodyOf(item);
    const settings = await new ContentContextBuilder(this.ctx).settings(org).catch(() => null);
    const rules = PLATFORM_RULES.LINKEDIN;
    const checks = validateLinkedInPost({ format: item.format, ...b, bannedPhrases: settings?.bannedPhrases ?? [] }, rules.maxCaptionChars, rules.maxHashtags);
    if (item.format === 'FEED_POST') {
      const approvedImage = await ContentAssetModel.exists({ organizationId: org, contentId: item._id, kind: 'IMAGE', status: 'GENERATED', archivedAt: null } as never);
      checks.push({ id: 'image', label: 'An image is attached', ok: Boolean(approvedImage), severity: 'WARNING', detail: approvedImage ? 'An image exists for this post.' : 'No generated image exists. Create or upload one in Visual design, or change the format to a text post.' });
    }
    const text = composeLinkedInText(b);
    const linked = pack ?? (item.objectiveLink ? await buildEvidencePack(org, String(item.objectiveLink.objectiveId), 'LINKEDIN_CONTENT') : null);
    const repurposed = (item.inputs as { repurposedFrom?: { contentId?: string } } | null)?.repurposedFrom;
    const source = repurposed?.contentId ? await sourceTextOf(org, repurposed.contentId) : null;
    if (linked) {
      const corpus = digits([JSON.stringify(linked.strategy ?? {}), JSON.stringify(linked.opportunity ?? {}), source?.text ?? '', ...linked.sources.map((s) => `${s.title} ${s.excerpt ?? ''}`), ...linked.findings.map((f) => f.text), ...linked.intake.map((i) => i.window)].join(' '));
      const novel = [...digits(text)].filter((n) => !corpus.has(n));
      checks.push({ id: 'figures', label: 'Figures are supported by the research', ok: novel.length === 0, severity: 'WARNING', detail: novel.length ? `These figures are not in the strategy, source content or linked research: ${novel.slice(0, 6).join(', ')}. Check or remove them.` : 'Every figure appears in the research, strategy or source content.' });
    }
    if (source) {
      const words = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter(Boolean);
      const sw = words(source.text).join(' ');
      const pw = words(text);
      let copied = false;
      for (let i = 0; i + 12 <= pw.length && !copied; i += 1) copied = sw.includes(pw.slice(i, i + 12).join(' '));
      checks.push({ id: 'not-copied', label: 'Written for LinkedIn, not copied from the source', ok: !copied, severity: 'WARNING', detail: copied ? `A passage of 12 or more words matches “${source.title}”. Rewrite it for LinkedIn.` : `No long passage matches “${source.title}”.` });
    }
    return { checks, blockers: checks.filter((c) => !c.ok && c.severity === 'BLOCKER').length, warnings: checks.filter((c) => !c.ok && c.severity === 'WARNING').length };
  }

  /** An approval that no longer matches the post (it was reopened or changed in Content Studio) is withdrawn from the objective. */
  private async reconcileApproval(a: LinkedInActor, o: ObjectiveDto, item: ContentItem) {
    const approval = this.out(o, 'review').approval;
    if (!approval || ['APPROVED', 'SCHEDULED', 'PUBLISHED'].includes(item.status)) return;
    const did = this.deliverableId(o, String(item._id));
    if (did) await this.objectives.resetDeliverableApproval(this.objActor(a), o.id, did).catch(() => undefined);
    await this.objectives.recordStepOutput(null, this.objActor(a), o.id, 'review', { approval: null }).catch(() => undefined);
  }

  async contentOf(a: LinkedInActor, objectiveId: string) {
    const o = await this.liObjective(a, objectiveId);
    const item = await this.itemOf(a, objectiveId);
    if (!item) return { contentId: null, status: null };
    await this.reconcileApproval(a, o, item);
    const dto = await this.content.dto(this.aiActor(a), item);
    const c = await this.checksFor(a.tenant.organizationId, item, null);
    return {
      contentId: String(item._id), status: item.status, version: item.version, title: item.title, format: item.format, formatLabel: LINKEDIN_FORMAT_LABELS[item.format as LinkedInPostFormat] ?? item.format, wordCount: item.wordCount, allowed: dto.allowed,
      generation: dto.generation?.status ?? null, checks: c.checks, blockers: c.blockers, warnings: c.warnings, repurposedFrom: ((item.inputs as { repurposedFrom?: unknown } | null)?.repurposedFrom ?? null) as { contentId: string; kind: string; title: string } | null,
      text: composeLinkedInText(this.bodyOf(item)), slides: this.bodyOf(item).slides,
    };
  }

  // ── AI edits (proposals) ───────────────────────────────────────────────

  private partOf(b: Body, target: string): string | null {
    if (target === 'hook') return b.hook;
    if (target === 'caption') return b.caption;
    if (target === 'cta') return b.cta;
    const n = Number(target.slice(6));
    return b.slides[n] ? b.slides[n]!.text : null;
  }

  async requestEdit(req: Request, a: LinkedInActor, objectiveId: string, input: LinkedInAiEditInput) {
    this.assertContent(a, P.CONTENT_GENERATE);
    if (!has(a.tenant, P.AI_USE)) throw Errors.forbidden('Your role cannot use AI');
    await this.liObjective(a, objectiveId);
    const item = await this.requireItem(a, objectiveId);
    const dto = await this.content.dto(this.aiActor(a), item);
    if (!dto.allowed.edit) throw Errors.forbidden('This post cannot be edited now (it may be in review or approved).');
    if (input.version !== item.version) throw Errors.conflict('The post changed. Save and reload before asking for an edit.');
    const original = this.partOf(this.bodyOf(item), input.target);
    if (original === null) throw Errors.notFound('That part of the post');
    if (input.selection && !original.includes(input.selection)) throw Errors.badRequest('The selected text was not found in that part of the post.');
    const pending = await BlogAiSuggestionModel.countDocuments({ organizationId: a.tenant.organizationId, objectiveId: new Types.ObjectId(objectiveId), status: 'PENDING' });
    if (pending >= 3) throw Errors.conflict('Wait for the earlier AI edits to finish.');
    const availability = await this.ai.orchestrator.availability(a.tenant.organizationId, 'content', 'LINKEDIN_EDIT');
    if (!availability.ok) throw new AppError(409, 'CONFLICT', availability.reason ?? 'No AI provider is available.');
    const sug = await BlogAiSuggestionModel.create({ organizationId: a.tenant.organizationId, objectiveId: new Types.ObjectId(objectiveId), contentId: item._id, action: input.action, target: input.target, instruction: input.instruction ?? null, tone: input.tone ?? null, original: original.slice(0, 60_000), selection: input.selection ?? null, status: 'PENDING', createdBy: a.userId });
    try {
      const task = await this.ai.orchestrator.submit(req, this.aiActor(a), 'LINKEDIN_EDIT', linkedinEditInputSchema.parse({ suggestionId: String(sug._id) }));
      await BlogAiSuggestionModel.updateOne({ _id: sug._id, organizationId: a.tenant.organizationId }, { $set: { taskId: task._id } });
    } catch (e) {
      await BlogAiSuggestionModel.deleteOne({ _id: sug._id, organizationId: a.tenant.organizationId });
      throw e;
    }
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.LINKEDIN_AI_EDIT, resourceType: 'BlogAiSuggestion', resourceId: sug._id, metadata: { action: input.action, target: input.target.startsWith('slide:') ? 'slide' : input.target, selection: Boolean(input.selection), label: LINKEDIN_AI_ACTION_LABELS[input.action] } });
    return this.suggestionDto(sug.toObject());
  }

  private suggestionDto(s: BlogAiSuggestion) {
    return { id: String(s._id), action: s.action, target: s.target, instruction: s.instruction, tone: s.tone, selection: s.selection, original: s.original.slice(0, 3000), status: s.status, result: s.result, error: s.error, createdAt: iso(s.createdAt)! };
  }

  async suggestions(a: LinkedInActor, objectiveId: string) {
    await this.liObjective(a, objectiveId);
    const rows = await BlogAiSuggestionModel.find({ organizationId: a.tenant.organizationId, objectiveId: new Types.ObjectId(objectiveId) }).sort({ createdAt: -1 }).limit(30).lean<BlogAiSuggestion[]>();
    const out: BlogAiSuggestion[] = [];
    for (const s of rows) {
      if (s.status === 'PENDING' && s.taskId) {
        const t = await AiTaskModel.findOne({ _id: s.taskId, organizationId: a.tenant.organizationId }, { status: 1, error: 1 }).lean<{ status: string; error?: { message?: string } | null }>();
        if (t && (t.status === 'FAILED' || t.status === 'CANCELLED')) {
          const error = t.status === 'CANCELLED' ? 'The AI edit was cancelled.' : (t.error?.message ?? 'The AI edit failed.');
          await BlogAiSuggestionModel.updateOne({ _id: s._id, organizationId: a.tenant.organizationId }, { $set: { status: 'FAILED', error } });
          out.push({ ...s, status: 'FAILED', error });
          continue;
        }
      }
      out.push(s);
    }
    return { items: out.map((s) => this.suggestionDto(s)) };
  }

  /**
   * Applies or dismisses a proposal. Applying is explicit and writes the proposed text into the post as a new
   * version in Content Studio; it is refused if the part changed after the proposal was made.
   */
  async setSuggestionStatus(req: Request, a: LinkedInActor, objectiveId: string, id: string, status: 'APPLIED' | 'REJECTED', version?: number, alternativeIndex?: number) {
    await this.liObjective(a, objectiveId);
    const org = a.tenant.organizationId;
    const sug = await BlogAiSuggestionModel.findOne({ _id: id, organizationId: org, objectiveId: new Types.ObjectId(objectiveId) }).lean<BlogAiSuggestion>();
    if (!sug || !['READY', 'FAILED'].includes(sug.status) || (status === 'APPLIED' && sug.status !== 'READY')) throw Errors.conflict('This suggestion is not ready or was already handled.');
    if (status === 'APPLIED') {
      this.assertContent(a, P.CONTENT_UPDATE);
      const item = await this.requireItem(a, objectiveId);
      const dto = await this.content.dto(this.aiActor(a), item);
      if (!dto.allowed.edit) throw Errors.forbidden('This post cannot be edited now (it may be in review or approved).');
      if (version === undefined || version !== item.version) throw Errors.conflict('The post changed. Reload and try again.');
      const text = sug.action === 'alt_hooks' ? sug.result?.alternatives[alternativeIndex ?? -1] : sug.result?.text;
      if (!text) throw Errors.badRequest(sug.action === 'alt_hooks' ? 'Choose one of the alternatives.' : 'The proposal has no text.');
      const body = JSON.parse(JSON.stringify(item.body)) as Record<string, unknown> & { slides?: Array<{ text: string }> };
      const field = sug.target === 'hook' || sug.target === 'caption' || sug.target === 'cta' ? sug.target : null;
      const slideIndex = field ? -1 : Number(sug.target.slice(6));
      const current = field ? String(body[field] ?? '') : (body.slides?.[slideIndex]?.text ?? null);
      if (current === null) throw Errors.notFound('That part of the post');
      let next: string;
      if (sug.selection) {
        if (!current.includes(sug.selection)) throw Errors.conflict('The selected text changed after the proposal was made. Ask again.');
        next = current.replace(sug.selection, text);
      } else {
        if (current !== sug.original) throw Errors.conflict('That part of the post changed after the proposal was made. Ask again.');
        next = text;
      }
      if (field) body[field] = next;
      else body.slides![slideIndex]!.text = next;
      await this.content.update(req, this.aiActor(a), String(item._id), { version: item.version, body, autosave: false } as never);
    }
    await BlogAiSuggestionModel.updateOne({ _id: sug._id, organizationId: org }, { $set: { status } });
    return this.suggestions(a, objectiveId);
  }

  // ── Visual design ──────────────────────────────────────────────────────

  private async brandOf(a: LinkedInActor): Promise<{ brand: SlidePageProps['brand']; source: 'SOP' | 'DEFAULT' }> {
    try {
      const sop = await sopOf(a.tenant.organizationId);
      return { brand: sop.brand as SlidePageProps['brand'], source: 'SOP' };
    } catch {
      return { brand: { ...DEFAULT_BRAND, name: a.tenant.organization.name ?? 'Your brand' }, source: 'DEFAULT' };
    }
  }

  private designOf(o: ObjectiveDto, slideCount: number): DesignRecord {
    const d = this.out(o, 'design').design as DesignRecord | undefined;
    const defaults = defaultSlideDesigns(slideCount);
    if (!d) return { version: 0, slides: defaults, updatedAt: '' };
    return { ...d, slides: Array.from({ length: slideCount }, (_, i) => d.slides[i] ?? defaults[i]!) };
  }

  private renderCapability() {
    if (!this.ctx.config.media.videoRenderEnabled) return { available: false, reason: 'Page rendering is disabled on this server (VIDEO_RENDER_ENABLED). Carousel pages cannot be exported as a PDF or images here.' };
    if (!(stillsOverride !== undefined ? stillsOverride : this.stills)) return { available: false, reason: 'The page renderer (apps/video) was not found on this server.' };
    return { available: true, reason: null as string | null };
  }

  async design(a: LinkedInActor, objectiveId: string) {
    const o = await this.liObjective(a, objectiveId);
    const item = await this.itemOf(a, objectiveId);
    const out = this.out(o, 'design');
    const media = item ? await this.content.mediaStatus(this.aiActor(a)).catch(() => null) : null;
    const dto = item ? await this.content.dto(this.aiActor(a), item) : null;
    const body = item ? this.bodyOf(item) : null;
    const brand = await this.brandOf(a);
    const design = this.designOf(o, body?.slides.length ?? 0);
    return {
      contentId: item ? String(item._id) : null, format: item?.format ?? null, contentVersion: item?.version ?? null, editable: o.allowed.edit && Boolean(dto?.allowed.edit), size: LINKEDIN_CAROUSEL_SIZE,
      slides: (body?.slides ?? []).map((s, i) => ({ index: i, title: s.title, text: s.text, layout: design.slides[i]!.layout, theme: design.slides[i]!.theme })),
      design: { version: design.version, saved: design.version > 0 }, versions: ((out.designVersions as Array<{ number: number; at: string; reason: string }> | undefined) ?? []).map((v) => ({ number: v.number, at: v.at, reason: v.reason })).reverse(),
      brand: brand.brand, brandSource: brand.source, capability: this.renderCapability(), image: media?.image ?? null,
      exports: ((out.exports as unknown[] | undefined) ?? []).slice(-LINKEDIN_LIMITS.exportsKept).reverse(),
    };
  }

  private async commitDesign(req: Request, a: LinkedInActor, o: ObjectiveDto, slides: LinkedInSlideDesign[], reason: string) {
    const out = this.out(o, 'design');
    const prev = (out.designVersions as Array<Record<string, unknown>> | undefined) ?? [];
    const number = (((out.design as { version?: number } | undefined)?.version) ?? 0) + 1;
    const at = new Date().toISOString();
    const design = { version: number, slides, updatedAt: at };
    await this.objectives.saveStep(req, this.objActor(a), o.id, 'design', { output: { ...out, design, designVersions: [...prev, { number, at, reason, slides }].slice(-LINKEDIN_LIMITS.designVersions) }, material: false });
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.LINKEDIN_DESIGN, resourceType: 'ObjectiveInstance', resourceId: new Types.ObjectId(o.id), metadata: { version: number, slides: slides.length } });
    return this.design(a, o.id);
  }

  private async designGuard(a: LinkedInActor, objectiveId: string) {
    const o = await this.liObjective(a, objectiveId);
    this.requireEdit(o);
    this.assertContent(a, P.CONTENT_UPDATE);
    const item = await this.requireItem(a, objectiveId);
    if (item.format !== 'CAROUSEL') throw Errors.conflict('Slide design applies to carousel posts.');
    const dto = await this.content.dto(this.aiActor(a), item);
    if (!dto.allowed.edit) throw Errors.forbidden('This post cannot be changed now (it may be in review or approved).');
    return { o, item };
  }

  async saveDesign(req: Request, a: LinkedInActor, objectiveId: string, input: LinkedInDesignInput) {
    const { o, item } = await this.designGuard(a, objectiveId);
    const count = this.bodyOf(item).slides.length;
    if (input.slides.length !== count) throw Errors.badRequest(`The design must have one entry for each of the ${count} slides.`);
    if (this.designOf(o, count).version !== input.version) throw Errors.conflict('The design changed. Reload and try again.');
    return this.commitDesign(req, a, o, input.slides, 'Edited by a person');
  }

  async restoreDesign(req: Request, a: LinkedInActor, objectiveId: string, versionNumber: number) {
    const { o, item } = await this.designGuard(a, objectiveId);
    const v = ((this.out(o, 'design').designVersions as Array<{ number: number; slides: LinkedInSlideDesign[] }> | undefined) ?? []).find((x) => x.number === versionNumber);
    if (!v) throw Errors.notFound('Design version');
    const count = this.bodyOf(item).slides.length;
    return this.commitDesign(req, a, o, Array.from({ length: count }, (_, i) => v.slides[i] ?? defaultSlideDesigns(count)[i]!), `Restored version ${versionNumber}`);
  }

  // ── Export ─────────────────────────────────────────────────────────────

  private plainExport(item: ContentItem, kind: 'text' | 'markdown') {
    const b = this.bodyOf(item);
    const text = composeLinkedInText(b);
    if (kind === 'text') return text + (b.slides.length ? `\n\n---\nCarousel slides\n${b.slides.map((s, i) => `${i + 1}. ${s.title}${s.text ? `\n${s.text}` : ''}`).join('\n\n')}` : '') + '\n';
    return `# ${item.title}\n\n${text}\n${b.slides.length ? `\n## Carousel slides\n\n${b.slides.map((s, i) => `### ${i + 1}. ${s.title}\n\n${s.text}`).join('\n\n')}\n` : ''}`;
  }

  private slug(s: string) {
    return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'linkedin-post';
  }

  async export(req: Request, a: LinkedInActor, objectiveId: string, format: LinkedInExportFormat) {
    const o = await this.liObjective(a, objectiveId);
    this.assertContent(a, P.CONTENT_READ);
    const item = await this.requireItem(a, objectiveId);
    const name = this.slug(item.title);
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.LINKEDIN_EXPORT, resourceType: 'ContentItem', resourceId: item._id, metadata: { format, status: item.status } });
    if (format === 'text') return { contentType: 'text/plain', filename: `${name}.txt`, content: Buffer.from(this.plainExport(item, 'text'), 'utf8') };
    if (format === 'markdown') return { contentType: 'text/markdown', filename: `${name}.md`, content: Buffer.from(this.plainExport(item, 'markdown'), 'utf8') };
    if (item.format !== 'CAROUSEL') throw Errors.conflict('Only carousel posts have pages to export.');
    const cap = this.renderCapability();
    if (!cap.available) throw new AppError(409, 'CONFLICT', cap.reason!);
    const body = this.bodyOf(item);
    if (body.slides.length < LINKEDIN_LIMITS.slidesMin) throw Errors.conflict('Write the carousel slides before exporting pages.');
    const org = String(a.tenant.organizationId);
    if (LinkedInService.exporting.has(org)) throw Errors.conflict('A page export is already running for this organization. Wait for it to finish.');
    LinkedInService.exporting.add(org);
    try {
      const { brand } = await this.brandOf(a);
      const design = this.designOf(o, body.slides.length);
      const pages: SlidePageProps[] = body.slides.map((s, i) => ({ size: LINKEDIN_CAROUSEL_SIZE, brand, slide: { layout: design.slides[i]!.layout, theme: design.slides[i]!.theme, title: s.title, text: s.text, index: i + 1, total: body.slides.length } }));
      const r = await (stillsOverride !== undefined ? stillsOverride! : this.stills!)(pages, { timeoutMs: EXPORT_TIMEOUT_MS });
      if (!r.ok) throw new AppError(502, 'INTERNAL_ERROR', r.error ?? 'The pages could not be rendered.');
      if (r.images.length !== pages.length || r.images.some((b) => !jpegInfo(b))) throw new AppError(502, 'INTERNAL_ERROR', 'The renderer returned pages that could not be checked.');
      const file = format === 'pdf' ? buildPdf(r.images) : buildZip(r.images.map((b, i) => ({ name: `${name}-slide-${String(i + 1).padStart(2, '0')}.jpg`, data: b })));
      const by = (await UserModel.findById(a.userId, { name: 1 }).lean<{ name: string }>())?.name ?? null;
      const record = { at: new Date().toISOString(), format, pages: pages.length, bytes: file.length, contentVersion: item.version, designVersion: design.version, by };
      await this.objectives.recordStepOutput(req, this.objActor(a), objectiveId, 'design', { exports: [...(((this.out(o, 'design').exports as unknown[] | undefined) ?? [])), record].slice(-LINKEDIN_LIMITS.exportsKept) }, { type: 'STEP_SAVED', text: `Exported ${pages.length} carousel pages as ${format === 'pdf' ? 'a PDF' : 'images'}` });
      return format === 'pdf' ? { contentType: 'application/pdf', filename: `${name}.pdf`, content: file } : { contentType: 'application/zip', filename: `${name}-slides.zip`, content: file };
    } finally {
      LinkedInService.exporting.delete(org);
    }
  }

  // ── Review bridge ──────────────────────────────────────────────────────

  private deliverableId(o: ObjectiveDto, contentId: string) {
    return o.deliverables.find((d) => d.kind === 'POST' && d.ref?.refId === contentId)?.id ?? null;
  }

  async requestReview(req: Request, a: LinkedInActor, objectiveId: string, note?: string) {
    const o = await this.liObjective(a, objectiveId);
    const item = await this.requireItem(a, objectiveId);
    if (item.generation?.status === 'PENDING') throw Errors.conflict('The post is still being generated.');
    const c = await this.checksFor(a.tenant.organizationId, item, null);
    if (c.blockers) throw Errors.conflict(`Fix these before asking for a review: ${c.checks.filter((x) => !x.ok && x.severity === 'BLOCKER').map((x) => x.label).join('; ')}.`);
    const deliverableId = this.deliverableId(o, String(item._id));
    if (!deliverableId) throw Errors.conflict('The post is not registered as a deliverable.');
    const actor = this.aiActor(a);
    if (['DRAFT', 'CHANGES_REQUESTED'].includes(item.status)) await this.content.review(req, actor, String(item._id), { action: 'submit', ...(note && { note }), version: item.version });
    const dto = await this.objectives.requestReview(req, this.objActor(a), objectiveId, { kind: 'DELIVERABLE', deliverableId, ...(note && { note }) } as never);
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.LINKEDIN_REVIEW, resourceType: 'ContentItem', resourceId: item._id, metadata: { event: 'requested', objectiveId } });
    return dto;
  }

  private async setContentStatus(item: ContentItem, to: ContentItem['status'], event: 'APPROVED' | 'CHANGES_REQUESTED' | 'REOPENED', actorId: Types.ObjectId, note: string | null) {
    const from = item.status;
    const updated = await ContentItemModel.findOneAndUpdate({ _id: item._id, organizationId: item.organizationId, status: from }, { $set: { status: to }, $inc: { version: 1 } }, { returnDocument: 'after' }).lean<ContentItem>();
    if (!updated) return;
    await ContentReviewModel.create({ organizationId: item.organizationId, contentId: item._id, event, fromStatus: from, toStatus: to, note, actorId, at: new Date() });
    await this.ctx.audit.record({ organizationId: item.organizationId, actorUserId: actorId, actorType: 'user', action: AUDIT_ACTIONS.LINKEDIN_REVIEW, resourceType: 'ContentItem', resourceId: item._id, metadata: { from, to } });
  }

  /** Mirrors an objective review decision onto the post. Approval records a decision only; it never publishes. */
  private async onReview(objectiveId: string, outcome: 'approved' | 'rejected' | 'withdrawn', comment: string | null, actor: ObjectiveActor) {
    const org = actor.tenant.organizationId;
    const item = await ContentItemModel.findOne({ organizationId: org, 'objectiveLink.objectiveId': new Types.ObjectId(objectiveId), archivedAt: null }).lean<ContentItem>();
    if (!item || item.status !== 'PENDING_REVIEW') return;
    if (outcome === 'approved') await this.setContentStatus(item, 'APPROVED', 'APPROVED', actor.userId, comment);
    else if (outcome === 'rejected') await this.setContentStatus(item, 'CHANGES_REQUESTED', 'CHANGES_REQUESTED', actor.userId, comment);
    else await this.setContentStatus(item, 'DRAFT', 'REOPENED', actor.userId, 'Review withdrawn');
    const reviewer = (await UserModel.findById(actor.userId, { name: 1 }).lean<{ name: string }>())?.name ?? null;
    await this.objectives.recordStepOutput(null, actor, objectiveId, 'review', outcome === 'approved' ? { approval: { approvedAt: new Date().toISOString(), reviewer, comment, contentVersion: item.version + 1 } } : { approval: null }).catch(() => undefined);
  }

  /** Approved content must be reopened to be changed; this also withdraws the approval on the objective and flags what rested on it. */
  async reopenApproved(req: Request, a: LinkedInActor, objectiveId: string) {
    const o = await this.liObjective(a, objectiveId);
    const item = await this.requireItem(a, objectiveId);
    await this.content.review(req, this.aiActor(a), String(item._id), { action: 'reopen', version: item.version });
    const did = this.deliverableId(o, String(item._id));
    if (did) await this.objectives.resetDeliverableApproval(this.objActor(a), objectiveId, did);
    await this.objectives.recordStepOutput(null, this.objActor(a), objectiveId, 'review', { approval: null }).catch(() => undefined);
    return this.objectives.reopenStep(req, this.objActor(a), objectiveId, 'review').catch(() => this.objectives.get(this.objActor(a), objectiveId));
  }

  // ── Publishing ─────────────────────────────────────────────────────────

  async publishing(a: LinkedInActor, objectiveId: string) {
    const o = await this.liObjective(a, objectiveId);
    const item = await this.requireItem(a, objectiveId);
    await this.reconcileApproval(a, o, item);
    const dto = await this.content.dto(this.aiActor(a), item);
    const c = await this.checksFor(a.tenant.organizationId, item, null);
    const health = await new IntegrationHealthService(this.ctx).registry(a.tenant.organizationId).catch(() => []);
    const pub = health.find((h) => h.entry.id === 'publishing');
    const events = await ContentReviewModel.find({ organizationId: a.tenant.organizationId, contentId: item._id, event: { $in: ['APPROVED', 'SCHEDULED', 'UNSCHEDULED', 'PUBLISHED', 'REOPENED', 'CHANGES_REQUESTED'] } }).sort({ at: -1 }).limit(20).lean();
    const names = new Map((await UserModel.find({ _id: { $in: events.map((e) => e.actorId).filter(Boolean) } }, { name: 1 }).lean<Array<{ _id: Types.ObjectId; name: string }>>()).map((u) => [String(u._id), u.name]));
    const design = this.out(o, 'design');
    const exports = ((design.exports as Array<{ contentVersion: number; format: string; at: string }> | undefined) ?? []);
    const readiness: LinkedInCheck[] = [
      { id: 'approved', label: 'Approved by a reviewer', ok: ['APPROVED', 'SCHEDULED', 'PUBLISHED'].includes(item.status), severity: 'BLOCKER', detail: `Status: ${item.status.toLowerCase().replace('_', ' ')}.` },
      ...c.checks.filter((x) => x.severity === 'BLOCKER' || !x.ok),
    ];
    if (item.format === 'CAROUSEL') {
      const fresh = exports.some((e) => e.format === 'pdf' && e.contentVersion >= item.version - 2);
      const any = exports.some((e) => e.format === 'pdf');
      readiness.push({ id: 'carousel-export', label: 'A carousel PDF has been exported', ok: fresh, severity: 'WARNING', detail: fresh ? 'A PDF was exported from this version of the post.' : any ? 'The post changed since the last PDF export. Export it again.' : 'No PDF has been exported yet. Until then only a text outline of the carousel exists.' });
    }
    return {
      contentId: String(item._id), status: item.status, version: item.version, format: item.format, allowed: dto.allowed, checks: readiness, text: composeLinkedInText(this.bodyOf(item)), slides: this.bodyOf(item).slides.length, pages: this.bodyOf(item).slides.map((s) => ({ title: s.title })),
      integration: { available: false, reason: pub?.availability === 'planned' || !pub ? 'No LinkedIn publishing integration is built. Export the post, publish it yourself on LinkedIn, then record the publication here.' : 'No publishing destination is connected.', setupPath: pub?.setupPath ?? null },
      schedule: item.schedule, publication: item.publication ? { publishedAt: item.publication.publishedAt, url: item.publication.url, recordedAt: iso(item.publication.recordedAt), method: item.publication.method } : null,
      history: events.map((e) => ({ event: e.event, at: iso(e.at)!, by: e.actorId ? (names.get(String(e.actorId)) ?? null) : null, note: e.note })), stepOutput: this.out(o, 'publishing'),
    };
  }

  async schedule(req: Request, a: LinkedInActor, objectiveId: string, input: { date: string; time?: string | undefined; timezone: string; version: number }) {
    await this.liObjective(a, objectiveId);
    const item = await this.requireItem(a, objectiveId);
    await this.content.schedule(req, this.aiActor(a), String(item._id), input);
    return this.publishing(a, objectiveId);
  }

  async unschedule(req: Request, a: LinkedInActor, objectiveId: string) {
    await this.liObjective(a, objectiveId);
    const item = await this.requireItem(a, objectiveId);
    await this.content.unschedule(req, this.aiActor(a), String(item._id));
    return this.publishing(a, objectiveId);
  }

  /** A person confirms the post was published on LinkedIn. Needs an approved post; nothing is sent anywhere. */
  async recordPublication(req: Request, a: LinkedInActor, objectiveId: string, input: LinkedInPublicationInput) {
    await this.liObjective(a, objectiveId);
    const item = await this.requireItem(a, objectiveId);
    if (input.version !== item.version) throw Errors.conflict('The post changed. Reload and try again.');
    const updated = await this.content.review(req, this.aiActor(a), String(item._id), { action: 'record_publication', ...(input.url && { publishedUrl: input.url }), ...(input.publishedAt && { publishedAt: input.publishedAt }), ...(input.note && { note: input.note }), version: item.version });
    const pub = updated.publication!;
    await this.objectives.recordStepOutput(req, this.objActor(a), objectiveId, 'publishing', { publication: { publishedAt: pub.publishedAt, url: pub.url, method: 'MANUAL_RECORD', recordedAt: iso(pub.recordedAt) } }, { type: 'STEP_SAVED', text: `Recorded publication${pub.url ? `: ${pub.url}` : ''}` });
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.LINKEDIN_PUBLICATION, resourceType: 'ContentItem', resourceId: item._id, metadata: { hasUrl: Boolean(pub.url) } });
    return this.publishing(a, objectiveId);
  }

  // ── Measurement ────────────────────────────────────────────────────────

  async measurement(a: LinkedInActor, objectiveId: string) {
    const o = await this.liObjective(a, objectiveId);
    const item = await this.itemOf(a, objectiveId);
    const entries = ((this.out(o, 'measurement').entries as unknown[] | undefined) ?? []) as Array<Record<string, unknown>>;
    return {
      publication: item?.publication ? { publishedAt: item.publication.publishedAt, url: item.publication.url } : null,
      analytics: { available: false, reason: 'No LinkedIn analytics integration is built, so impressions, reactions, comments, shares, clicks and leads cannot be fetched. Enter them by hand from LinkedIn.', requires: ['A LinkedIn page analytics integration, not built yet'], setupPath: '/workspace/service-settings' },
      entries,
    };
  }

  async addMeasurementEntry(req: Request, a: LinkedInActor, objectiveId: string, input: LinkedInMeasurementEntryInput) {
    const o = await this.liObjective(a, objectiveId);
    this.requireEdit(o);
    const entries = ((this.out(o, 'measurement').entries as unknown[] | undefined) ?? []) as Array<Record<string, unknown>>;
    if (entries.length >= LINKEDIN_LIMITS.measurementEntries) throw Errors.conflict('This objective holds the maximum number of measurement entries.');
    const by = (await UserModel.findById(a.userId, { name: 1 }).lean<{ name: string }>())?.name ?? null;
    const entry = { id: new Types.ObjectId().toString().slice(-10), at: new Date().toISOString(), observedOn: input.observedOn ?? null, publishedOn: input.publishedOn ?? null, postUrl: input.postUrl ?? null, by, note: input.note ?? '', metrics: input.metrics ?? null, source: 'manual' };
    return this.objectives.recordStepOutput(req, this.objActor(a), objectiveId, 'measurement', { entries: [...entries, entry] }, { type: 'STEP_SAVED', text: 'Added a measurement entry' });
  }
}
