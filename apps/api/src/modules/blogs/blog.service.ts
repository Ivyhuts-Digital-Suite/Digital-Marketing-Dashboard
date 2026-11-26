import type { Request } from 'express';
import { Types } from 'mongoose';
import { AUDIT_ACTIONS, BLOG_AI_ACTION_LABELS, OBJECTIVE_TYPE_DEFS, PERMISSIONS, RESEARCH_TYPE_DEFS, type BlogExportFormat, type ResearchKind } from '@mp/shared';
import type { ObjectiveDto } from '@mp/types';
import type { BlogAiEditInput, BlogMeasurementEntryInput, BlogOpportunityListQuery, BlogPublicationInput, BlogTargetInput } from '@mp/validators';
import type { AppContext } from '../../app-context';
import { AppError, Errors } from '../../lib/errors';
import { paginationMeta } from '../../lib/http';
import type { AiModule } from '../ai/ai.routes';
import { AiTaskModel } from '../ai/models/runtime.models';
import { startStrategyTask, strategyTaskStatus } from '../objectives/strategy-task';
import { has, type AiActor } from '../ai/runtime/tenant';
import { crmViewer } from '../crm/access';
import { ContentStudioService } from '../content-studio/content.service';
import { ContentItemModel, ContentReviewModel, type ContentItem } from '../content-studio/models';
import { ObjectiveReviewModel } from '../objectives/models';
import { attachOpportunityToStep } from '../objectives/attach-opportunity';
import { ObjectiveService, type Actor as ObjectiveActor } from '../objectives/objective.service';
import { IntegrationHealthService } from '../settings/integration-health';
import { ResearchService, type ResearchActor } from '../research/research.service';
import { UserModel } from '../users/user.model';
import { buildExport } from './export';
import { BlogAiSuggestionModel, BlogOpportunityModel, type BlogAiSuggestion, type BlogOpportunity } from './models';
import { OpportunityGenerator } from './opportunities';
import { analyzeSeo, type SeoBody } from './seo';
import { blogStrategyInputSchema } from './agent';

const P = PERMISSIONS;
const iso = (d: Date | null | undefined) => (d ? new Date(d).toISOString() : null);
const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const plain = (html: string) => html.replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();

export type BlogActor = ResearchActor;

/** Compact copy of an opportunity kept on the objective's step (the full record stays in its own collection). */
function compact(o: BlogOpportunity) {
  return {
    id: String(o._id), title: o.title, topic: o.topic, themeId: o.themeId, country: o.country, city: o.city, university: o.university, audience: o.audience, segment: o.segment, intake: o.intake, searchIntent: o.searchIntent,
    angle: o.angle, rationale: o.rationale, competitorGap: o.competitorGap, ivyhutsRelevance: o.ivyhutsRelevance, keywords: o.keywords.slice(0, 6), keywordMetrics: o.keywordMetrics, evidence: o.evidence.slice(0, 6),
    libraryOverlap: o.libraryOverlap, researchSessionIds: o.researchSessionIds, support: o.support, unavailable: o.unavailable.slice(0, 6), generatedAt: iso(o.generatedAt),
  };
}

export function opportunityDto(o: BlogOpportunity) {
  return { ...compact(o), status: o.status, objectiveId: o.objectiveId ? String(o.objectiveId) : null, supportScore: o.supportScore, batchId: o.batchId, target: o.target, evidence: o.evidence };
}

/**
 * The Blog objective service. A blog is a Content Studio article (one record, shared with the Content
 * Library); the objective adds the market, opportunity, research, strategy, SEO and the bridge to the
 * Phase 2 review. Nothing here publishes: publication is only ever recorded by a person.
 */
export class BlogService {
  readonly research: ResearchService;
  readonly content: ContentStudioService;
  readonly objectives: ObjectiveService;
  private readonly generator: OpportunityGenerator;
  private static listening = false;

  constructor(private readonly ctx: AppContext, private readonly ai: AiModule) {
    this.research = new ResearchService(ctx, ai);
    this.content = new ContentStudioService(ctx, ai);
    this.objectives = new ObjectiveService(ctx);
    this.generator = new OpportunityGenerator(this.research);
    // Keep the article and the objective's review decisions in step, whichever API is used (once per process).
    if (!BlogService.listening) {
      BlogService.listening = true;
      ObjectiveService.approvalGuards.push(async (e) => {
        if (e.type !== 'BLOG' || e.subject.kind !== 'DELIVERABLE') return;
        await this.guardApproval(e.objectiveId, e.subject.deliverableId!, e.actor);
      });
      ObjectiveService.reviewListeners.push(async (e) => {
        if (e.type !== 'BLOG' || e.subject.kind !== 'DELIVERABLE') return;
        // Only a decision about the article moves the article; other deliverables can be reviewed on their own.
        if (!(await this.articleDeliverable(e.objectiveId, e.subject.deliverableId!, e.actor))) return;
        await this.onReview(e.objectiveId, e.outcome, e.comment, e.actor);
      });
      ObjectiveService.completionGuards.push(async (e) => {
        if (e.type !== 'BLOG' || e.stepId !== 'review') return;
        // Only the current workflow has the article review; version 1 objectives complete as they always did.
        const o = await this.objectives.get(e.actor, e.objectiveId);
        if (o.workflow.version < 2) return;
        if (!(await this.approvalHolds(e.actor, o))) throw Errors.conflict('The article has not been approved in its current form. Ask for a review first.');
      });
    }
  }

  // ── Actors and guards ──────────────────────────────────────────────────

  private aiActor = (a: BlogActor): AiActor => ({ tenant: a.tenant, viewer: crmViewer(a.tenant, a.userId), userId: a.userId });
  private objActor = (a: BlogActor): ObjectiveActor => ({ tenant: a.tenant, userId: a.userId });
  private assertContent(a: BlogActor, p: (typeof P)[keyof typeof P]) {
    if (!has(a.tenant, p)) throw Errors.forbidden('You do not have permission for this');
  }

  private async blogObjective(a: BlogActor, id: string): Promise<ObjectiveDto> {
    this.assertContent(a, OBJECTIVE_TYPE_DEFS.BLOG.permissions.read);
    const o = await this.objectives.get(this.objActor(a), id);
    if (o.type !== 'BLOG') throw Errors.notFound('Blog objective');
    return o;
  }
  private out = (o: ObjectiveDto, step: string) => (o.steps.find((s) => s.id === step)?.output ?? {}) as Record<string, unknown>;

  /** The article that belongs to this objective, if one was created. */
  private async itemOf(a: BlogActor, objectiveId: string): Promise<ContentItem | null> {
    return ContentItemModel.findOne({ organizationId: a.tenant.organizationId, 'objectiveLink.objectiveId': new Types.ObjectId(objectiveId), archivedAt: null }).lean<ContentItem>();
  }
  private async requireItem(a: BlogActor, objectiveId: string): Promise<ContentItem> {
    const item = await this.itemOf(a, objectiveId);
    if (!item) throw Errors.conflict('Create the blog draft first.');
    return item;
  }

  // ── Opportunities ──────────────────────────────────────────────────────

  async generateOpportunities(req: Request, a: BlogActor, target: BlogTargetInput) {
    this.assertContent(a, P.CONTENT_CREATE);
    const docs = await this.generator.generate(a.tenant.organizationId, a.userId, { countries: target.countries, cities: target.cities, universities: target.universities, intake: target.intake ?? null, context: target.context ?? null });
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.BLOG_OPPORTUNITIES, resourceType: 'BlogOpportunity', resourceId: docs[0]?._id ?? new Types.ObjectId(), metadata: { count: docs.length, places: target.countries.length + target.cities.length + target.universities.length } });
    return { batchId: docs[0]?.batchId ?? null, items: docs.map(opportunityDto) };
  }

  async listOpportunities(a: BlogActor, q: BlogOpportunityListQuery) {
    this.assertContent(a, OBJECTIVE_TYPE_DEFS.BLOG.permissions.read);
    const org = a.tenant.organizationId;
    const batches = await BlogOpportunityModel.aggregate<{ _id: string; at: Date; n: number; target: BlogOpportunity['target'] }>([{ $match: { organizationId: org } }, { $group: { _id: '$batchId', at: { $max: '$generatedAt' }, n: { $sum: 1 }, target: { $first: '$target' } } }, { $sort: { at: -1 } }, { $limit: 10 }]);
    const batchId = q.batchId ?? batches[0]?._id;
    const filter: Record<string, unknown> = { organizationId: org, ...(batchId && { batchId }) };
    if (q.country) filter.country = { $regex: `^${escapeRegex(q.country)}$`, $options: 'i' };
    if (q.city) filter.city = { $regex: `^${escapeRegex(q.city)}$`, $options: 'i' };
    if (q.status) filter.status = q.status;
    else filter.status = { $ne: 'DISMISSED' };
    if (q.support) filter.support = q.support;
    if (q.theme) filter.themeId = q.theme;
    if (q.q) filter.$or = [{ title: { $regex: escapeRegex(q.q), $options: 'i' } }, { topic: { $regex: escapeRegex(q.q), $options: 'i' } }];
    const sort: Record<string, 1 | -1> = q.sort === 'title' ? { title: 1 } : q.sort === 'newest' ? { generatedAt: -1 } : { supportScore: -1, title: 1 };
    const [rows, total] = await Promise.all([BlogOpportunityModel.find(filter).sort(sort).skip((q.page - 1) * q.limit).limit(q.limit).lean<BlogOpportunity[]>(), BlogOpportunityModel.countDocuments(filter)]);
    return { items: rows.map(opportunityDto), meta: { pagination: paginationMeta(q.page, q.limit, total) }, batchId: batchId ?? null, batches: batches.map((b) => ({ id: b._id, generatedAt: iso(b.at)!, count: b.n, target: b.target })) };
  }

  private async opportunity(a: BlogActor, id: string): Promise<BlogOpportunity> {
    this.assertContent(a, OBJECTIVE_TYPE_DEFS.BLOG.permissions.read);
    const o = await BlogOpportunityModel.findOne({ _id: id, organizationId: a.tenant.organizationId }).lean<BlogOpportunity>();
    if (!o) throw Errors.notFound('Opportunity');
    return o;
  }

  async setOpportunityStatus(a: BlogActor, id: string, status: BlogOpportunity['status']) {
    const o = await this.opportunity(a, id);
    this.assertContent(a, P.CONTENT_CREATE);
    const u = await BlogOpportunityModel.findOneAndUpdate({ _id: o._id, organizationId: a.tenant.organizationId }, { $set: { status } }, { returnDocument: 'after' }).lean<BlogOpportunity>();
    return opportunityDto(u!);
  }

  /** Puts the opportunity on an existing blog objective's first step (the selection the rest of the workflow uses). */
  async attachOpportunity(req: Request, a: BlogActor, opportunityId: string, objectiveId: string) {
    const o = await this.opportunity(a, opportunityId);
    const current = await this.blogObjective(a, objectiveId);
    const dto = await attachOpportunityToStep(this.objectives, req, this.objActor(a), current, { target: o.target, output: { opportunity: compact(o), opportunityId: String(o._id), selectedAt: new Date().toISOString() }, label: `Blog opportunity: ${o.title}`, note: `${o.rationale}` });
    await BlogOpportunityModel.updateOne({ _id: o._id, organizationId: a.tenant.organizationId }, { $set: { status: 'SAVED', objectiveId: new Types.ObjectId(objectiveId) } });
    return dto;
  }

  async createObjectiveFromOpportunity(req: Request, a: BlogActor, opportunityId: string) {
    const o = await this.opportunity(a, opportunityId);
    const created = await this.objectives.create(req, this.objActor(a), { type: 'BLOG', title: o.title, description: o.rationale.slice(0, 400) });
    const dto = await this.attachOpportunity(req, a, opportunityId, created.id);
    return dto;
  }

  /** Existing blog articles that already cover a topic in a place (so a new one differentiates instead of duplicating). */
  async libraryOverlap(a: BlogActor, q: string, place?: string) {
    this.assertContent(a, P.CONTENT_READ);
    const terms = q.toLowerCase().split(/\s+/).filter((t) => t.length > 2).slice(0, 5);
    const filter: Record<string, unknown> = { organizationId: a.tenant.organizationId, platform: 'BLOG', archivedAt: null, ...(terms.length && { $and: terms.map((t) => ({ searchText: { $regex: escapeRegex(t) } })) }) };
    if (place) (filter.$and as unknown[]).push({ searchText: { $regex: escapeRegex(place.toLowerCase()) } });
    const rows = await ContentItemModel.find(filter, { title: 1, status: 1, publication: 1, updatedAt: 1 }).sort({ updatedAt: -1 }).limit(10).lean<ContentItem[]>();
    return { items: rows.map((r) => ({ contentId: String(r._id), title: r.title, status: r.status, publishedUrl: r.publication?.url ?? null, updatedAt: iso(r.updatedAt) })) };
  }

  // ── Research ───────────────────────────────────────────────────────────

  /**
   * Starts the research a blog needs, for its selected opportunity: the place (country, city or
   * university), competitor content and search intent. Each session is linked to the Research step and
   * attached as evidence. Research that cannot run (no provider) is reported, never faked.
   */
  async startResearch(req: Request, a: BlogActor, objectiveId: string) {
    const o = await this.blogObjective(a, objectiveId);
    if (!o.allowed.edit) throw Errors.forbidden('You cannot change this objective right now');
    const opp = this.out(o, 'opportunity').opportunity as ReturnType<typeof compact> | undefined;
    if (!opp) throw Errors.conflict('Select an opportunity first.');
    const availability = await this.research.availability(a);
    const place = opp.university ?? opp.city ?? opp.country ?? '';
    const kind: ResearchKind = opp.university ? 'UNIVERSITY_MARKET' : opp.city ? 'CITY' : 'COUNTRY';
    const wanted: Array<{ type: ResearchKind; title: string; context: Record<string, unknown> }> = [
      { type: kind, title: `${RESEARCH_TYPE_DEFS[kind].label}: ${place}`, context: { country: opp.country ?? undefined, city: opp.city ?? undefined, university: opp.university ?? undefined, topic: opp.topic } },
      { type: 'COMPETITOR_CONTENT', title: `Competitor content: ${opp.topic} (${place})`, context: { topic: `${opp.topic} ${place}`.trim(), country: opp.country ?? undefined, city: opp.city ?? undefined } },
      { type: 'SEARCH_INTENT', title: `Search intent: ${opp.title}`, context: { topic: opp.title, keywords: opp.keywords.slice(0, 3).map((k) => k.term) } },
    ];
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
      // The step's completion criterion: the sessions this objective's research rests on.
      const ids = [...new Set([...(((this.out(o, 'research').researchSessionIds as string[] | undefined) ?? [])), ...started.map((x) => x.id)])].slice(0, 20);
      await this.objectives.recordStepOutput(req, this.objActor(a), objectiveId, 'research', { researchSessionIds: ids }, { type: 'STEP_SAVED', text: `Started ${started.length} research session${started.length === 1 ? '' : 's'}` }).catch(() => undefined);
    }
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.BLOG_RESEARCH, resourceType: 'ObjectiveInstance', resourceId: new Types.ObjectId(objectiveId), metadata: { started: started.length, skipped: skipped.length } });
    return { started, skipped };
  }

  // ── Strategy ───────────────────────────────────────────────────────────

  async generateStrategy(req: Request, a: BlogActor, objectiveId: string) {
    const o = await this.blogObjective(a, objectiveId);
    if (!o.allowed.edit) throw Errors.forbidden('You cannot change this objective right now');
    if (!this.out(o, 'opportunity').opportunity) throw Errors.conflict('Select an opportunity first.');
    const meta = this.out(o, 'strategy').strategyMeta as { status?: string } | undefined;
    if (meta?.status === 'PENDING') throw Errors.conflict('A strategy is already being generated.');
    const availability = await this.ai.orchestrator.availability(a.tenant.organizationId, 'content', 'BLOG_STRATEGY');
    if (!availability.ok) throw new AppError(409, 'CONFLICT', availability.reason ?? 'No AI provider is available.');
    const task = await startStrategyTask(this.objectives, req, this.objActor(a), objectiveId, this.out(o, 'strategy'), {}, () =>
      this.ai.orchestrator.submit(req, this.aiActor(a), 'BLOG_STRATEGY', blogStrategyInputSchema.parse({ objectiveId, requestId: new Types.ObjectId().toString() })));
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.BLOG_STRATEGY, resourceType: 'ObjectiveInstance', resourceId: new Types.ObjectId(objectiveId), metadata: { taskId: String(task._id) } });
    return { taskId: String(task._id) };
  }

  /** Reports the strategy task; if it failed after being queued, records that on the step so the page stops waiting. */
  async strategyStatus(a: BlogActor, objectiveId: string) {
    const o = await this.blogObjective(a, objectiveId);
    return strategyTaskStatus(this.objectives, this.objActor(a), o, 'BLOG_STRATEGY');
  }

  // ── Creating the article ───────────────────────────────────────────────

  /** Completes the registration of an article whose creation stopped part way: the deliverable, then the step. */
  private async ensureArticleRegistered(req: Request, a: BlogActor, o: ObjectiveDto, contentId: string, title: string) {
    if (!o.deliverables.some((d) => d.stepId === 'creation' && d.ref?.refId === contentId)) {
      await this.objectives.addDeliverable(req, this.objActor(a), o.id, { kind: 'BLOG_ARTICLE', title: title.slice(0, 200), stepId: 'creation', model: 'ContentItem', refId: contentId } as never);
    }
    if (this.out(o, 'creation').contentId !== contentId) {
      await this.objectives.saveStep(req, this.objActor(a), o.id, 'creation', { output: { ...this.out(o, 'creation'), contentId, createdAt: new Date().toISOString() }, material: false });
    }
  }

  /** Creates (once) the Content Studio article for this objective and registers it as the deliverable. */
  async createDraft(req: Request, a: BlogActor, objectiveId: string, mode: 'ai' | 'blank') {
    this.assertContent(a, P.CONTENT_CREATE);
    const o = await this.blogObjective(a, objectiveId);
    if (!o.allowed.edit) throw Errors.forbidden('You cannot change this objective right now');
    const existing = await this.itemOf(a, objectiveId);
    if (existing) {
      await this.ensureArticleRegistered(req, a, o, String(existing._id), existing.title);
      return { contentId: String(existing._id), taskId: null, existing: true };
    }
    const opp = this.out(o, 'opportunity').opportunity as ReturnType<typeof compact> | undefined;
    const strategy = this.out(o, 'strategy').strategy as Record<string, unknown> | undefined;
    if (!opp) throw Errors.conflict('Select an opportunity first.');
    if (mode === 'ai' && !strategy) throw Errors.conflict('Create the strategy first, or start from a blank draft.');
    const actor = this.aiActor(a);
    const sessions = await this.research.list(a, { objectiveId, page: 1, limit: 20 } as never).catch(() => ({ items: [] as Array<{ id: string }> }));
    const place = [opp.university, opp.city, opp.country].filter(Boolean).join(', ');
    const primary = String(strategy?.primaryKeyword ?? opp.keywords[0]?.term ?? opp.topic).slice(0, 100);
    const words = Math.min(4000, Math.max(300, Number(strategy?.lengthWords ?? 1200) || 1200));
    let contentId: string;
    let taskId: string | null = null;
    if (mode === 'ai') {
      const input = {
        topic: String(strategy?.angle ?? opp.topic).slice(0, 300), primaryKeyword: primary, secondaryKeywords: ((strategy?.secondaryKeywords as string[] | undefined) ?? []).slice(0, 10), audience: String(strategy?.audience ?? opp.audience).slice(0, 300),
        searchIntent: String(strategy?.searchIntent ?? opp.searchIntent) as 'INFORMATIONAL', category: 'Student accommodation', wordCount: words, language: 'en', tone: strategy?.tone ? String(strategy.tone).slice(0, 200) : undefined, market: place.slice(0, 150),
        purpose: 'EDUCATIONAL' as const, objective: String(strategy?.objective ?? opp.rationale).slice(0, 300), cta: strategy?.ctaStrategy ? String(strategy.ctaStrategy).slice(0, 200) : undefined, title: opp.title.slice(0, 200),
        secondaryKeywordsFromStrategy: undefined, researchSessionIds: sessions.items.map((s) => s.id).slice(0, 6), clientRequestId: `blog-${objectiveId}`,
      };
      const res = await this.content.generate(req, actor, 'BLOG', input as never);
      contentId = res.item.id;
      taskId = res.taskId;
    } else {
      const doc = await this.content.createManual(req, actor, { type: 'BLOG', platform: 'BLOG', format: 'BLOG_ARTICLE', purpose: 'EDUCATIONAL', title: opp.title.slice(0, 200), tags: [], language: 'en', objective: String(strategy?.objective ?? opp.rationale).slice(0, 500), audience: String(strategy?.audience ?? opp.audience).slice(0, 500) } as never);
      contentId = String((doc as { _id: Types.ObjectId })._id);
      const sections = ((strategy?.structure as Array<{ heading: string }> | undefined) ?? []).slice(0, 12).map((s, i) => ({ id: `section-${i + 1}`, level: 2, heading: s.heading.slice(0, 200), html: '' }));
      await this.content.update(req, actor, contentId, { version: (doc as { version: number }).version, autosave: true, body: { seoTitle: '', metaDescription: '', slug: '', primaryKeyword: primary, secondaryKeywords: ((strategy?.secondaryKeywords as string[] | undefined) ?? []).slice(0, 15), searchIntent: String(strategy?.searchIntent ?? opp.searchIntent), introduction: '', sections, faqs: [], conclusion: '', cta: '', internalLinks: [], externalReferences: [], statistics: [], imageSuggestions: [], featuredImage: { description: '', prompt: '' }, seoChecklist: [] } } as never).catch(() => undefined);
    }
    await ContentItemModel.updateOne({ _id: contentId, organizationId: a.tenant.organizationId }, { $set: { objectiveLink: { objectiveId: new Types.ObjectId(objectiveId), stepId: 'creation' } } });
    await this.objectives.addDeliverable(req, this.objActor(a), objectiveId, { kind: 'BLOG_ARTICLE', title: opp.title.slice(0, 200), stepId: 'creation', model: 'ContentItem', refId: contentId } as never);
    await this.objectives.saveStep(req, this.objActor(a), objectiveId, 'creation', { output: { ...this.out(o, 'creation'), contentId, createdAt: new Date().toISOString(), mode }, material: false });
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.BLOG_DRAFT, resourceType: 'ContentItem', resourceId: new Types.ObjectId(contentId), metadata: { mode, objectiveId } });
    return { contentId, taskId, existing: false };
  }

  async contentOf(a: BlogActor, objectiveId: string) {
    await this.reconcileApproval(a, await this.blogObjective(a, objectiveId));
    const item = await this.itemOf(a, objectiveId);
    if (!item) return { contentId: null, status: null };
    const dto = await this.content.dto(this.aiActor(a), item);
    return { contentId: String(item._id), status: item.status, version: item.version, title: item.title, wordCount: item.wordCount, allowed: dto.allowed, generation: dto.generation?.status ?? null };
  }

  // ── AI edits (proposals) ───────────────────────────────────────────────

  async requestEdit(req: Request, a: BlogActor, objectiveId: string, input: BlogAiEditInput) {
    this.assertContent(a, P.CONTENT_GENERATE);
    if (!has(a.tenant, P.AI_USE)) throw Errors.forbidden('Your role cannot use AI');
    const o = await this.blogObjective(a, objectiveId);
    const item = await this.requireItem(a, objectiveId);
    const dto = await this.content.dto(this.aiActor(a), item);
    if (!dto.allowed.edit) throw Errors.forbidden('This article cannot be edited now (it may be in review or approved).');
    if (input.version !== item.version) throw Errors.conflict('The article changed. Save and reload before asking for an edit.');
    const body = item.body as SeoBody & { sections?: Array<{ id: string; heading: string; html: string }> };
    let original = '';
    if (input.target === 'title') original = item.title;
    else if (input.target === 'introduction') original = plain(body.introduction ?? '');
    else if (input.target === 'conclusion') original = plain(body.conclusion ?? '');
    else if (input.target === 'cta') original = body.cta ?? '';
    else if (input.target === 'faqs') original = (body.faqs ?? []).map((f) => `${f.question}\n${f.answer}`).join('\n\n');
    else if (input.target === 'seo') original = `${body.seoTitle ?? ''}\n${body.metaDescription ?? ''}`;
    else {
      const s = body.sections?.find((x) => x.id === input.target.slice(8));
      if (!s) throw Errors.notFound('Section');
      original = `${s.heading}\n${plain(s.html)}`;
    }
    if (input.selection && !original.includes(input.selection.trim().slice(0, 40))) throw Errors.badRequest('The selected text was not found in that part of the article.');
    const pending = await BlogAiSuggestionModel.countDocuments({ organizationId: a.tenant.organizationId, objectiveId: new Types.ObjectId(objectiveId), status: 'PENDING' });
    if (pending >= 3) throw Errors.conflict('Wait for the earlier AI edits to finish.');
    const availability = await this.ai.orchestrator.availability(a.tenant.organizationId, 'content', 'BLOG_EDIT');
    if (!availability.ok) throw new AppError(409, 'CONFLICT', availability.reason ?? 'No AI provider is available.');
    const sug = await BlogAiSuggestionModel.create({ organizationId: a.tenant.organizationId, objectiveId: new Types.ObjectId(objectiveId), contentId: item._id, action: input.action, target: input.target, instruction: input.instruction ?? null, tone: input.tone ?? null, original: original.slice(0, 60_000), selection: input.selection ?? null, status: 'PENDING', createdBy: a.userId });
    try {
      const task = await this.ai.orchestrator.submit(req, this.aiActor(a), 'BLOG_EDIT', { suggestionId: String(sug._id) });
      await BlogAiSuggestionModel.updateOne({ _id: sug._id, organizationId: a.tenant.organizationId }, { $set: { taskId: task._id } });
    } catch (e) {
      await BlogAiSuggestionModel.deleteOne({ _id: sug._id, organizationId: a.tenant.organizationId });
      throw e;
    }
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.BLOG_AI_EDIT, resourceType: 'BlogAiSuggestion', resourceId: sug._id, metadata: { action: input.action, target: input.target.startsWith('section:') ? 'section' : input.target, selection: Boolean(input.selection), label: BLOG_AI_ACTION_LABELS[input.action] } });
    void o;
    return this.suggestionDto(sug.toObject());
  }

  private suggestionDto(s: BlogAiSuggestion) {
    return { id: String(s._id), action: s.action, target: s.target, instruction: s.instruction, tone: s.tone, selection: s.selection, status: s.status, result: s.result, error: s.error, createdAt: iso(s.createdAt)!, contentVersionHint: null };
  }

  async suggestions(a: BlogActor, objectiveId: string) {
    await this.blogObjective(a, objectiveId);
    const rows = await BlogAiSuggestionModel.find({ organizationId: a.tenant.organizationId, objectiveId: new Types.ObjectId(objectiveId) }).sort({ createdAt: -1 }).limit(30).lean<BlogAiSuggestion[]>();
    // A task that failed after it was queued leaves the suggestion pending; say so instead of waiting forever.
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

  async setSuggestionStatus(a: BlogActor, objectiveId: string, id: string, status: 'APPLIED' | 'REJECTED') {
    await this.blogObjective(a, objectiveId);
    const r = await BlogAiSuggestionModel.updateOne({ _id: id, organizationId: a.tenant.organizationId, objectiveId: new Types.ObjectId(objectiveId), status: 'READY' }, { $set: { status } });
    if (!r.matchedCount) throw Errors.conflict('This suggestion is not ready or was already handled.');
    return this.suggestions(a, objectiveId);
  }

  // ── SEO ────────────────────────────────────────────────────────────────

  /** Real pages an article may link to: published articles with a recorded URL, and Ivyhuts listing pages from listing data. */
  private async linkCandidates(a: BlogActor, item: ContentItem, opp: Record<string, unknown> | null) {
    const org = a.tenant.organizationId;
    const published = await ContentItemModel.find({ organizationId: org, platform: 'BLOG', 'publication.url': { $ne: null }, _id: { $ne: item._id } }, { title: 1, publication: 1 }).sort({ updatedAt: -1 }).limit(8).lean<ContentItem[]>();
    const internal: Array<{ anchor: string; target: string; basis: string }> = published.filter((p) => p.publication?.url).map((p) => ({ anchor: p.title, target: p.publication!.url!, basis: 'A published article in your library' }));
    const base = await this.research.registry.insight.baseUrl(org);
    const city = (opp?.city as string | null) ?? null;
    if (base && city) {
      const inv = await this.research.registry.insight.inventory(org, { city }).catch(() => null);
      for (const r of (inv?.residences ?? []).filter((x) => x.slug).slice(0, 3)) internal.push({ anchor: r.name, target: `${base}/property/${r.slug}`, basis: `Ivyhuts listing page, taken from the listing data for ${city}` });
    }
    const sessions = await this.research.list(a, { objectiveId: String(item.objectiveLink?.objectiveId ?? ''), page: 1, limit: 8 } as never).catch(() => ({ items: [] as Array<{ id: string }> }));
    const external: Array<{ title: string; url: string; publisher: string | null; tier: string; sessionId: string }> = [];
    for (const s of sessions.items) {
      const full = await this.research.get(a, s.id).catch(() => null);
      for (const src of full?.sources ?? []) if (src.url && src.type === 'WEB' && !src.flagged && !external.some((e) => e.url === src.url)) external.push({ title: src.title, url: src.url, publisher: src.publisher, tier: src.reliability.tier, sessionId: s.id });
    }
    external.sort((x, y) => Number(y.tier === 'public_record') - Number(x.tier === 'public_record'));
    return { internal, external: external.slice(0, 10) };
  }

  async seo(a: BlogActor, objectiveId: string) {
    const o = await this.blogObjective(a, objectiveId);
    const item = await this.requireItem(a, objectiveId);
    const strategy = this.out(o, 'strategy').strategy as { lengthWords?: number } | undefined;
    const opp = (this.out(o, 'opportunity').opportunity ?? null) as Record<string, unknown> | null;
    const candidates = await this.linkCandidates(a, item, opp);
    const analysis = analyzeSeo({ title: item.title, body: item.body as SeoBody, language: item.language, targetWords: strategy?.lengthWords ?? null, knownLinkTargets: candidates.internal.map((c) => c.target) });
    return { analysis, internalLinkCandidates: candidates.internal, externalSourceCandidates: candidates.external, keywordMetrics: { available: false, reason: 'No keyword data provider is connected: search volume, difficulty and trends are not available.' }, contentVersion: item.version };
  }

  // ── Review bridge ──────────────────────────────────────────────────────

  private deliverableId(o: ObjectiveDto, contentId: string) {
    return o.deliverables.find((d) => d.kind === 'BLOG_ARTICLE' && d.ref?.refId === contentId)?.id ?? null;
  }

  /** Submits the article for review in Content Studio and asks for the objective's Phase 2 review of the same deliverable. */
  async requestReview(req: Request, a: BlogActor, objectiveId: string, note?: string) {
    const o = await this.blogObjective(a, objectiveId);
    const item = await this.requireItem(a, objectiveId);
    if (item.wordCount < 50) throw Errors.conflict('Write the article before asking for a review.');
    if (item.generation?.status === 'PENDING') throw Errors.conflict('The article is still being generated.');
    const deliverableId = this.deliverableId(o, String(item._id));
    if (!deliverableId) throw Errors.conflict('The article is not registered as a deliverable.');
    const actor = this.aiActor(a);
    if (['DRAFT', 'CHANGES_REQUESTED'].includes(item.status)) await this.content.review(req, actor, String(item._id), { action: 'submit', ...(note && { note }), version: item.version });
    const dto = await this.objectives.requestReview(req, this.objActor(a), objectiveId, { kind: 'DELIVERABLE', deliverableId, ...(note && { note }) } as never);
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.BLOG_REVIEW, resourceType: 'ContentItem', resourceId: item._id, metadata: { event: 'requested', objectiveId } });
    return dto;
  }

  private async setContentStatus(item: ContentItem, to: ContentItem['status'], event: 'APPROVED' | 'CHANGES_REQUESTED' | 'REOPENED', actorId: Types.ObjectId, note: string | null) {
    const from = item.status;
    const updated = await ContentItemModel.findOneAndUpdate({ _id: item._id, organizationId: item.organizationId, status: from }, { $set: { status: to }, $inc: { version: 1 } }, { returnDocument: 'after' }).lean<ContentItem>();
    if (!updated) return;
    await ContentReviewModel.create({ organizationId: item.organizationId, contentId: item._id, event, fromStatus: from, toStatus: to, note, actorId, at: new Date() });
    await this.ctx.audit.record({ organizationId: item.organizationId, actorUserId: actorId, actorType: 'user', action: AUDIT_ACTIONS.BLOG_REVIEW, resourceType: 'ContentItem', resourceId: item._id, metadata: { from, to } });
  }

  private async articleDeliverable(objectiveId: string, deliverableId: string, actor: ObjectiveActor) {
    const o = await this.objectives.get(actor, objectiveId);
    const d = o.deliverables.find((x) => x.id === deliverableId);
    // Version 1 objectives have no linked article: their reviews work as they always did.
    return o.workflow.version >= 2 && d && d.kind === 'BLOG_ARTICLE' ? d : null;
  }

  /** When the article was last submitted for review. Editing it at all requires leaving review, then submitting again. */
  private lastSubmitted = (org: Types.ObjectId, contentId: Types.ObjectId) =>
    ContentReviewModel.findOne({ organizationId: org, contentId, event: 'SUBMITTED' }).sort({ at: -1, _id: -1 }).lean<{ at: Date }>();

  /** Runs inside the objective's review decision: only the complete article that was submitted for this request can be approved. */
  private async guardApproval(objectiveId: string, deliverableId: string, actor: ObjectiveActor) {
    const d = await this.articleDeliverable(objectiveId, deliverableId, actor);
    if (!d) return;
    const org = actor.tenant.organizationId;
    const item = await ContentItemModel.findOne({ organizationId: org, 'objectiveLink.objectiveId': new Types.ObjectId(objectiveId), archivedAt: null }).lean<ContentItem>();
    if (!item || String(item._id) !== d.ref?.refId) throw Errors.conflict('The article this review is about is no longer available.');
    if (item.generation?.status === 'PENDING') throw Errors.conflict('The article is still being generated.');
    if (item.wordCount < 50) throw Errors.conflict('The article is not written yet, so it cannot be approved.');
    if (!['PENDING_REVIEW', 'APPROVED'].includes(item.status)) throw Errors.conflict('The article is not waiting for review. Withdraw this request and ask for a review again.');
    const [review, submitted] = await Promise.all([
      ObjectiveReviewModel.findOne({ organizationId: org, objectiveId: new Types.ObjectId(objectiveId), 'subject.deliverableId': deliverableId, status: 'PENDING' }).lean<{ requestedAt: Date }>(),
      this.lastSubmitted(org, item._id),
    ]);
    if (!review || !submitted || submitted.at > review.requestedAt) throw Errors.conflict('The article changed after this review was requested. Withdraw the request and ask for a review again.');
  }

  /** Whether the objective's approval covers the article as it is now. */
  private async approvalHolds(actor: ObjectiveActor, o: ObjectiveDto) {
    const org = actor.tenant.organizationId;
    const item = await ContentItemModel.findOne({ organizationId: org, 'objectiveLink.objectiveId': new Types.ObjectId(o.id), archivedAt: null }).lean<ContentItem>();
    if (!item || !['APPROVED', 'SCHEDULED', 'PUBLISHED'].includes(item.status)) return false;
    const did = this.deliverableId(o, String(item._id));
    if (!did) return false;
    const [review, submitted] = await Promise.all([
      ObjectiveReviewModel.findOne({ organizationId: org, objectiveId: new Types.ObjectId(o.id), 'subject.deliverableId': did, status: 'APPROVED' }).sort({ requestedAt: -1 }).lean<{ requestedAt: Date }>(),
      this.lastSubmitted(org, item._id),
    ]);
    return Boolean(review && submitted && submitted.at <= review.requestedAt);
  }

  /** An approval that no longer covers the article (it was reopened or resubmitted in Content Studio) is withdrawn from the objective. */
  private async reconcileApproval(a: BlogActor, o: ObjectiveDto) {
    const item = await this.itemOf(a, o.id);
    if (!item) return;
    const did = this.deliverableId(o, String(item._id));
    const claimed = Boolean(this.out(o, 'review').approval) || o.deliverables.find((d) => d.id === did)?.approval === 'APPROVED';
    if (!did || !claimed || (await this.approvalHolds(this.objActor(a), o))) return;
    // A reader who may not change the objective leaves it for the next one who can; the completion guard enforces it meanwhile.
    if (!o.allowed.edit) return;
    await this.objectives.resetDeliverableApproval(this.objActor(a), o.id, did);
    await this.objectives.recordStepOutput(null, this.objActor(a), o.id, 'review', { approval: null });
  }

  /** Mirrors an objective review decision onto the article. Approval records a decision only; it never publishes. */
  private async onReview(objectiveId: string, outcome: 'approved' | 'rejected' | 'withdrawn', comment: string | null, actor: ObjectiveActor) {
    const org = actor.tenant.organizationId;
    const item = await ContentItemModel.findOne({ organizationId: org, 'objectiveLink.objectiveId': new Types.ObjectId(objectiveId), archivedAt: null }).lean<ContentItem>();
    // Content Studio may already have approved the same submitted article; the objective still records its own decision.
    if (!item || (item.status !== 'PENDING_REVIEW' && !(outcome === 'approved' && item.status === 'APPROVED'))) return;
    if (item.status === 'PENDING_REVIEW') {
      if (outcome === 'approved') await this.setContentStatus(item, 'APPROVED', 'APPROVED', actor.userId, comment);
      else if (outcome === 'rejected') await this.setContentStatus(item, 'CHANGES_REQUESTED', 'CHANGES_REQUESTED', actor.userId, comment);
      else await this.setContentStatus(item, 'DRAFT', 'REOPENED', actor.userId, 'Review withdrawn');
    }
    const reviewer = (await UserModel.findById(actor.userId, { name: 1 }).lean<{ name: string }>())?.name ?? null;
    const patch = outcome === 'approved' ? { approval: { approvedAt: new Date().toISOString(), reviewer, comment } } : { approval: null };
    await this.objectives.recordStepOutput(null, actor, objectiveId, 'review', patch).catch(() => undefined);
  }

  /** Approved content must be reopened to be edited; this also withdraws the approval on the objective and flags what rested on it. */
  async reopenApproved(req: Request, a: BlogActor, objectiveId: string) {
    const o = await this.blogObjective(a, objectiveId);
    const item = await this.requireItem(a, objectiveId);
    await this.content.review(req, this.aiActor(a), String(item._id), { action: 'reopen', version: item.version });
    const did = this.deliverableId(o, String(item._id));
    if (did) await this.objectives.resetDeliverableApproval(this.objActor(a), objectiveId, did);
    await this.objectives.recordStepOutput(null, this.objActor(a), objectiveId, 'review', { approval: null }).catch(() => undefined);
    const dto = await this.objectives.reopenStep(req, this.objActor(a), objectiveId, 'review').catch(() => this.objectives.get(this.objActor(a), objectiveId));
    return dto;
  }

  // ── Publishing ─────────────────────────────────────────────────────────

  async publishing(a: BlogActor, objectiveId: string) {
    await this.reconcileApproval(a, await this.blogObjective(a, objectiveId));
    const o = await this.blogObjective(a, objectiveId);
    const item = await this.requireItem(a, objectiveId);
    const dto = await this.content.dto(this.aiActor(a), item);
    const seo = await this.seo(a, objectiveId);
    const b = item.body as SeoBody;
    const health = await new IntegrationHealthService(this.ctx).registry(a.tenant.organizationId).catch(() => []);
    const pub = health.find((h) => h.entry.id === 'publishing');
    const events = await ContentReviewModel.find({ organizationId: a.tenant.organizationId, contentId: item._id, event: { $in: ['APPROVED', 'SCHEDULED', 'UNSCHEDULED', 'PUBLISHED', 'REOPENED', 'CHANGES_REQUESTED'] } }).sort({ at: -1 }).limit(20).lean();
    const names = new Map((await UserModel.find({ _id: { $in: events.map((e) => e.actorId).filter(Boolean) } }, { name: 1 }).lean<Array<{ _id: Types.ObjectId; name: string }>>()).map((u) => [String(u._id), u.name]));
    const checks = [
      { id: 'approved', label: 'Approved by a reviewer', ok: ['APPROVED', 'SCHEDULED', 'PUBLISHED'].includes(item.status), detail: `Status: ${item.status.toLowerCase().replace('_', ' ')}.` },
      { id: 'metadata', label: 'SEO title, meta description and slug are set', ok: Boolean(b.seoTitle && b.metaDescription && b.slug), detail: 'These are the fields a website needs to publish the article.' },
      { id: 'seo', label: 'No open SEO issues', ok: seo.analysis.summary.open === 0, detail: `${seo.analysis.summary.open} open issue${seo.analysis.summary.open === 1 ? '' : 's'}.` },
      { id: 'sources', label: 'Sources are cited', ok: (b.externalReferences ?? []).length > 0, detail: `${(b.externalReferences ?? []).length} source link${(b.externalReferences ?? []).length === 1 ? '' : 's'} in the article.` },
    ];
    return {
      contentId: String(item._id), status: item.status, allowed: dto.allowed, checks,
      integration: { available: false, reason: pub?.availability === 'planned' || !pub ? 'No publishing integration is built yet. Export the article, publish it yourself, then record the publication here.' : 'No publishing destination is connected.', setupPath: pub?.setupPath ?? null },
      schedule: item.schedule, publication: item.publication ? { publishedAt: item.publication.publishedAt, url: item.publication.url, recordedAt: iso(item.publication.recordedAt), method: item.publication.method } : null,
      history: events.map((e) => ({ event: e.event, at: iso(e.at)!, by: e.actorId ? (names.get(String(e.actorId)) ?? null) : null, note: e.note })),
      stepOutput: this.out(o, 'publishing'),
    };
  }

  async export(req: Request, a: BlogActor, objectiveId: string, format: BlogExportFormat) {
    await this.blogObjective(a, objectiveId);
    this.assertContent(a, P.CONTENT_READ);
    const item = await this.requireItem(a, objectiveId);
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.BLOG_EXPORT, resourceType: 'ContentItem', resourceId: item._id, metadata: { format, status: item.status } });
    return buildExport({ title: item.title, status: item.status, language: item.language, body: item.body as SeoBody & { sections?: Array<{ heading: string; level: number; html: string }> }, publicationUrl: item.publication?.url ?? null }, format);
  }

  /** A person confirms the article was published elsewhere. Needs an approved article; nothing is sent anywhere. */
  async recordPublication(req: Request, a: BlogActor, objectiveId: string, input: BlogPublicationInput) {
    const o = await this.blogObjective(a, objectiveId);
    const item = await this.requireItem(a, objectiveId);
    if (input.version !== item.version) throw Errors.conflict('The article changed. Reload and try again.');
    const updated = await this.content.review(req, this.aiActor(a), String(item._id), { action: 'record_publication', ...(input.url && { publishedUrl: input.url }), ...(input.publishedAt && { publishedAt: input.publishedAt }), ...(input.note && { note: input.note }), version: item.version });
    const pub = updated.publication!;
    const publication = { publishedAt: pub.publishedAt, url: pub.url, method: 'MANUAL_RECORD', recordedAt: iso(pub.recordedAt) };
    await this.objectives.recordStepOutput(req, this.objActor(a), objectiveId, 'publishing', { publication }, { type: 'STEP_SAVED', text: `Recorded publication${pub.url ? `: ${pub.url}` : ''}` });
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.BLOG_PUBLICATION, resourceType: 'ContentItem', resourceId: item._id, metadata: { hasUrl: Boolean(pub.url) } });
    void o;
    return this.publishing(a, objectiveId);
  }

  // ── Measurement ────────────────────────────────────────────────────────

  async measurement(a: BlogActor, objectiveId: string) {
    const o = await this.blogObjective(a, objectiveId);
    const item = await this.itemOf(a, objectiveId);
    const health = await new IntegrationHealthService(this.ctx).registry(a.tenant.organizationId).catch(() => []);
    const ga = health.find((h) => h.entry.id === 'google_analytics');
    const entries = ((this.out(o, 'measurement').entries as unknown[] | undefined) ?? []) as Array<Record<string, unknown>>;
    return {
      publication: item?.publication ? { publishedAt: item.publication.publishedAt, url: item.publication.url } : null,
      analytics: { available: false, reason: ga?.availability === 'planned' || !ga ? 'No web analytics integration is built yet, so views, organic traffic, impressions, clicks, CTR, engagement and conversions cannot be measured here.' : 'Analytics is not connected.', requires: ['A web analytics integration (Google Analytics), not built yet', 'A Search Console connection for impressions, clicks and CTR (not built yet)'], setupPath: '/workspace/service-settings' },
      entries,
    };
  }

  async addMeasurementEntry(req: Request, a: BlogActor, objectiveId: string, input: BlogMeasurementEntryInput) {
    const o = await this.blogObjective(a, objectiveId);
    const entries = ((this.out(o, 'measurement').entries as unknown[] | undefined) ?? []) as Array<Record<string, unknown>>;
    if (entries.length >= 100) throw Errors.conflict('This objective holds the maximum number of measurement notes.');
    const by = (await UserModel.findById(a.userId, { name: 1 }).lean<{ name: string }>())?.name ?? null;
    const entry = { id: new Types.ObjectId().toString().slice(-10), at: new Date().toISOString(), observedOn: input.observedOn ?? null, by, note: input.note, metrics: input.metrics ?? null, source: 'manual' };
    return this.objectives.recordStepOutput(req, this.objActor(a), objectiveId, 'measurement', { entries: [...entries, entry] }, { type: 'STEP_SAVED', text: 'Added a measurement note' });
  }
}
