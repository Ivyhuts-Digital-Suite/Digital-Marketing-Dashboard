import type { Request } from 'express';
import { Types } from 'mongoose';
import {
  addDays,
  AUDIT_ACTIONS,
  CONTENT_ACTION_LABELS,
  CONTENT_LIMITS,
  CONTENT_STATUS_LABELS,
  CONTENT_STATUSES,
  CONTENT_TRANSITIONS,
  EDITABLE_CONTENT_STATUSES,
  type ObjectiveType,
  PERMISSIONS,
  PLATFORM_RULES,
  todayIn,
  type ContentAction,
  type ContentFormat,
  type ContentPlatform,
  type ContentReviewEvent,
  type ContentStatus,
} from '@mp/shared';
import type { CalendarEntryDto, CalendarPlanDto, ContentAssetDto, ContentItemDto, ContentListItemDto, ContentOverviewDto, ContentPerformanceDto, ContentReviewEventDto, ContentSettingsDto, ContentSuggestionDto, ContentSuggestionsDto, ContentVersionDto } from '@mp/types';
import { blogBodySchema, campaignsQuerySchema, socialBodySchema, type BlogGenerateInput, type ContentCreateInput, type ContentLibraryQuery, type ContentSettingsInput, type ContentUpdateInput, type SocialGenerateInput } from '@mp/validators';
import type { AppContext } from '../../app-context';
import { imageFor, storageFor } from '../settings/runtime';
import { AppError, Errors } from '../../lib/errors';
import type { AiModule } from '../ai/ai.routes';
import { BrainItemModel, BrainProfileModel } from '../ai/models/brain.models';
import { ResearchReportModel, StrategyModel } from '../ai/models/documents.models';
import { AiTaskModel } from '../ai/models/runtime.models';
import { documentAccess, has, type AiActor } from '../ai/runtime/tenant';
import { AudienceSegmentModel } from '../optimization/models';
import { CampaignModel } from '../integrations/models/ad-entities.model';
import { AnalyticsService } from '../performance/analytics/analytics.service';
import { UserModel } from '../users/user.model';
import { ContentContextBuilder } from './context';
import {
  ContentAssetModel,
  ContentBriefModel,
  ContentCollectionModel,
  ContentCalendarEntryModel,
  ContentGenerationRunModel,
  ContentItemModel,
  ContentReviewModel,
  ContentSettingsModel,
  ContentVersionModel,
  type ContentAsset,
  type ContentCalendarEntry,
  type ContentItem,
  type ContentVersion,
  type StoredSource,
} from './models';
import { sanitizeHtml, htmlToText } from './sanitize';
import { emitIntelligenceEvent } from '../intelligence/events';

const P = PERMISSIONS;
const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const iso = (d: Date | null | undefined) => (d ? new Date(d).toISOString() : null);


/**
 * Content Studio (M11): content items, generation through the M6 orchestrator, versions, review
 * workflow, internal calendar, library, assets and settings. Everything is organization-scoped;
 * editing someone else's content needs content:manage; nothing is published externally.
 */
export class ContentStudioService {
  /** Told after an item's review status changes or it is archived, so work that relied on its approval can follow. */
  static readonly statusListeners: Array<(actor: AiActor, item: ContentItem) => Promise<void>> = [];
  /** Whether the objective that made an item still approves it (null: the item needs only its studio approval). */
  static sourceAuthorization: ((org: Types.ObjectId, item: ContentItem) => Promise<{ eligible: boolean; reason: string | null; objective: { id: string; type: ObjectiveType; title: string } | null } | null>) | null = null;
  readonly context: ContentContextBuilder;

  constructor(private readonly ctx: AppContext, private readonly ai: AiModule) {
    this.context = new ContentContextBuilder(ctx);
  }

  // ── Helpers ────────────────────────────────────────────────────────────

  private async assertSourceApproved(item: ContentItem) {
    const source = await ContentStudioService.sourceAuthorization?.(item.organizationId, item);
    if (source && !source.eligible) throw Errors.conflict(`${source.reason} Approve it there before scheduling or recording publication.`);
  }

  /** A listener that fails never undoes the change; the approval is checked again wherever it is relied on. */
  private async statusChanged(actor: AiActor, item: ContentItem) {
    for (const l of ContentStudioService.statusListeners) {
      await l(actor, item).catch((err) => this.ctx.logger.warn({ err: { message: (err as Error).message }, contentId: String(item._id) }, 'A content status listener failed'));
    }
  }

  async find(actor: AiActor, id: string, includeArchived = true): Promise<ContentItem> {
    if (!Types.ObjectId.isValid(id)) throw Errors.notFound('Content');
    const item = await ContentItemModel.findOne({ _id: new Types.ObjectId(id), organizationId: actor.tenant.organizationId, ...(!includeArchived && { archivedAt: null }) }).lean<ContentItem>();
    if (!item) throw Errors.notFound('Content');
    return this.settle(item);
  }

  /** A generation whose AI task ended without output is shown as failed with the task's safe error. */
  private async settle(item: ContentItem): Promise<ContentItem> {
    if (item.generation?.status !== 'PENDING' || !item.generation.taskId) return item;
    const task = await AiTaskModel.findOne({ _id: item.generation.taskId, organizationId: item.organizationId }, { status: 1, error: 1 }).lean();
    if (!task || (task.status !== 'FAILED' && task.status !== 'CANCELLED')) return item;
    const error = task.error?.message ?? 'Generation failed.';
    await ContentItemModel.updateOne({ _id: item._id, organizationId: item.organizationId, 'generation.status': 'PENDING' }, { $set: { 'generation.status': 'FAILED', 'generation.error': error } });
    if (item.generation.runId) await ContentGenerationRunModel.updateOne({ _id: item.generation.runId, organizationId: item.organizationId }, { $set: { status: 'FAILED', error } });
    return { ...item, generation: { ...item.generation, status: 'FAILED', error } };
  }

  private isOwner(actor: AiActor, item: Pick<ContentItem, 'ownerId'>) {
    return Boolean(actor.userId && item.ownerId.equals(actor.userId));
  }

  private canEdit(actor: AiActor, item: ContentItem) {
    return has(actor.tenant, P.CONTENT_UPDATE) && (this.isOwner(actor, item) || has(actor.tenant, P.CONTENT_MANAGE)) && !item.archivedAt && EDITABLE_CONTENT_STATUSES.includes(item.status) && item.generation?.status !== 'PENDING';
  }

  private assertEdit(actor: AiActor, item: ContentItem) {
    if (!has(actor.tenant, P.CONTENT_UPDATE) || (!this.isOwner(actor, item) && !has(actor.tenant, P.CONTENT_MANAGE))) throw Errors.forbidden('You can edit only your own content');
    if (item.archivedAt) throw Errors.conflict('Restore the content before editing it.');
    if (!EDITABLE_CONTENT_STATUSES.includes(item.status)) throw Errors.conflict('Approved or submitted content cannot be edited. Reopen it as a draft first.');
    if (item.generation?.status === 'PENDING') throw Errors.conflict('Generation is still running for this content.');
  }

  private async event(item: Pick<ContentItem, '_id' | 'organizationId'>, event: ContentReviewEvent, actorId: Types.ObjectId | null, fromStatus: ContentStatus | null, toStatus: ContentStatus | null, note: string | null = null) {
    await ContentReviewModel.create({ organizationId: item.organizationId, contentId: item._id, event, fromStatus, toStatus, note, actorId, at: new Date() });
  }

  private audit(req: Request, action: (typeof AUDIT_ACTIONS)[keyof typeof AUDIT_ACTIONS], item: Pick<ContentItem, '_id' | 'platform' | 'format' | 'status'>, metadata: Record<string, unknown> = {}) {
    return this.ctx.audit.recordFromRequest(req, { action, resourceType: 'ContentItem', resourceId: item._id, metadata: { platform: item.platform, format: item.format, status: item.status, ...metadata } });
  }

  private async users(ids: Array<Types.ObjectId | null | undefined>) {
    const list = ids.filter(Boolean) as Types.ObjectId[];
    const rows = list.length ? await UserModel.find({ _id: { $in: list } }, { name: 1 }).lean() : [];
    return (id: Types.ObjectId | null | undefined) => (id ? { id: String(id), name: rows.find((u) => u._id.equals(id))?.name ?? 'Former member' } : null);
  }

  private async campaigns(actor: AiActor, ids: Array<Types.ObjectId | null | undefined>) {
    const list = ids.filter(Boolean) as Types.ObjectId[];
    const rows = list.length && has(actor.tenant, P.CAMPAIGNS_READ) ? await CampaignModel.find({ organizationId: actor.tenant.organizationId, _id: { $in: list } }, { name: 1, provider: 1 }).lean() : [];
    return (id: Types.ObjectId | null | undefined) => (id ? { id: String(id), name: rows.find((c) => c._id.equals(id))?.name ?? 'Campaign' } : null);
  }

  /** Names for lineage references (strategy, segment, brief, collections), resolved within the organization and the member's access. */
  private async lineage(actor: AiActor, refs: { strategyIds: Array<Types.ObjectId | null | undefined>; segmentIds: Array<Types.ObjectId | null | undefined>; briefIds: Array<Types.ObjectId | null | undefined>; collectionIds: Types.ObjectId[] }) {
    const org = actor.tenant.organizationId;
    const ids = (l: Array<Types.ObjectId | null | undefined>) => [...new Set(l.filter(Boolean).map(String))].map((s) => new Types.ObjectId(s));
    const [strategies, segments, briefs, collections] = await Promise.all([
      ids(refs.strategyIds).length && has(actor.tenant, P.AI_READ) ? StrategyModel.find({ organizationId: org, _id: { $in: ids(refs.strategyIds) }, ...documentAccess(actor.viewer) }, { title: 1 }).lean() : [],
      ids(refs.segmentIds).length && has(actor.tenant, P.AUDIENCES_READ) ? AudienceSegmentModel.find({ organizationId: org, _id: { $in: ids(refs.segmentIds) } }, { name: 1 }).lean() : [],
      ids(refs.briefIds).length ? ContentBriefModel.find({ organizationId: org, _id: { $in: ids(refs.briefIds) } }, { title: 1 }).lean() : [],
      refs.collectionIds.length ? ContentCollectionModel.find({ organizationId: org, _id: { $in: ids(refs.collectionIds) } }, { name: 1 }).lean() : [],
    ]);
    const find = <T extends { _id: Types.ObjectId }>(rows: T[], id: Types.ObjectId | null | undefined) => (id ? rows.find((r) => r._id.equals(id)) : undefined);
    return {
      // A reference the member cannot read is shown without its title rather than hidden.
      strategy: (id: Types.ObjectId | null) => (id ? { id: String(id), title: find(strategies, id)?.title ?? 'Strategy (restricted)' } : null),
      segment: (id: Types.ObjectId | null) => (id ? { id: String(id), name: find(segments, id)?.name ?? 'Audience segment' } : null),
      brief: (id: Types.ObjectId | null) => (id ? { id: String(id), title: find(briefs, id)?.title ?? 'Brief' } : null),
      collections: (l: Types.ObjectId[]) => l.map((id) => find(collections, id)).filter((c): c is NonNullable<typeof c> => Boolean(c)).map((c) => ({ id: String(c._id), name: c.name })),
    };
  }

  async dto(actor: AiActor, item: ContentItem): Promise<ContentItemDto> {
    const [user, campaign, lineage] = await Promise.all([
      this.users([item.ownerId, item.createdBy, item.publication?.recordedBy]),
      this.campaigns(actor, [item.campaignId]),
      this.lineage(actor, { strategyIds: [item.strategyId], segmentIds: [item.audienceSegmentId], briefIds: [item.briefId], collectionIds: item.collectionIds ?? [] }),
    ]);
    const g = item.generation;
    const source = (await ContentStudioService.sourceAuthorization?.(item.organizationId, item)) ?? null;
    const authorized = source?.eligible !== false;
    const reviewable = has(actor.tenant, P.CONTENT_APPROVE) && !item.archivedAt;
    return {
      id: String(item._id),
      type: item.type,
      platform: item.platform,
      format: item.format,
      purpose: item.purpose,
      title: item.title,
      status: item.status,
      language: item.language,
      tags: item.tags,
      campaign: campaign(item.campaignId),
      owner: user(item.ownerId),
      createdBy: user(item.createdBy),
      body: item.body ?? {},
      inputs: item.inputs,
      generation: g
        ? {
            status: g.status,
            taskId: g.taskId ? String(g.taskId) : null,
            error: g.error,
            meta: g.provider ? { provider: g.provider as never, model: g.model ?? '', executionId: g.executionId ? String(g.executionId) : null, contextVersion: null, generatedAt: iso(g.generatedAt) ?? '', fallbackFrom: g.fallbackFrom } : null,
            contextVersion: g.contextVersion,
            sources: g.sources.map((s) => ({ ...s, asOf: iso(s.asOf) })),
            notes: g.notes,
          }
        : null,
      schedule: item.schedule,
      wordCount: item.wordCount,
      version: item.version,
      archivedAt: iso(item.archivedAt),
      createdAt: item.createdAt.toISOString(),
      updatedAt: item.updatedAt.toISOString(),
      objective: item.objective ?? null,
      audience: item.audience ?? null,
      strategy: lineage.strategy(item.strategyId ?? null),
      audienceSegment: lineage.segment(item.audienceSegmentId ?? null),
      brief: lineage.brief(item.briefId ?? null),
      objectiveLink: item.objectiveLink ? { objectiveId: String(item.objectiveLink.objectiveId), stepId: item.objectiveLink.stepId } : null,
      collections: lineage.collections(item.collectionIds ?? []),
      evidence: (g?.status === 'SUCCEEDED' && g.sources.length ? g.sources : (item.evidence ?? [])).map((x) => ({ ...x, asOf: iso(x.asOf) })),
      publication: item.publication ? { publishedAt: item.publication.publishedAt, url: item.publication.url, recordedAt: item.publication.recordedAt.toISOString(), recordedBy: user(item.publication.recordedBy), method: item.publication.method } : null,
      sourceApproval: source,
      allowed: {
        edit: this.canEdit(actor, item),
        generate: this.canEdit(actor, item) && has(actor.tenant, P.CONTENT_GENERATE) && has(actor.tenant, P.AI_USE),
        submit: ['DRAFT', 'CHANGES_REQUESTED'].includes(item.status) && !item.archivedAt && has(actor.tenant, P.CONTENT_UPDATE) && (this.isOwner(actor, item) || has(actor.tenant, P.CONTENT_MANAGE)) && item.generation?.status !== 'PENDING',
        review: reviewable && item.status === 'PENDING_REVIEW',
        schedule: authorized && has(actor.tenant, P.CONTENT_SCHEDULE) && !item.archivedAt && ['APPROVED', 'SCHEDULED'].includes(item.status),
        archive: !item.archivedAt && has(actor.tenant, P.CONTENT_DELETE) && (this.isOwner(actor, item) || has(actor.tenant, P.CONTENT_MANAGE)),
        restore: Boolean(item.archivedAt) && has(actor.tenant, P.CONTENT_DELETE) && (this.isOwner(actor, item) || has(actor.tenant, P.CONTENT_MANAGE)),
        reopen: !item.archivedAt && ['APPROVED', 'SCHEDULED'].includes(item.status) && (has(actor.tenant, P.CONTENT_APPROVE) || has(actor.tenant, P.CONTENT_MANAGE)),
        recordPublication: authorized && !item.archivedAt && ['APPROVED', 'SCHEDULED'].includes(item.status) && has(actor.tenant, P.CONTENT_SCHEDULE),
      },
    };
  }

  private async listDtos(actor: AiActor, items: ContentItem[]): Promise<ContentListItemDto[]> {
    const [user, campaign] = await Promise.all([this.users(items.map((i) => i.ownerId)), this.campaigns(actor, items.map((i) => i.campaignId))]);
    return items.map((i) => ({ id: String(i._id), type: i.type, objectiveId: i.objectiveLink ? String(i.objectiveLink.objectiveId) : null, platform: i.platform, format: i.format, title: i.title, status: i.status, tags: i.tags, owner: user(i.ownerId), campaign: campaign(i.campaignId), generationStatus: i.generation?.status ?? null, scheduleDate: i.schedule?.date ?? null, objective: i.objective ?? null, briefId: i.briefId ? String(i.briefId) : null, collectionIds: (i.collectionIds ?? []).map(String), archivedAt: iso(i.archivedAt), createdAt: i.createdAt.toISOString(), updatedAt: i.updatedAt.toISOString() }));
  }

  private emptyBody(type: 'SOCIAL' | 'BLOG') {
    return (type === 'BLOG' ? blogBodySchema : socialBodySchema).parse({}) as Record<string, unknown>;
  }

  /** Validates a body for the item's type and sanitizes blog HTML. */
  private cleanBody(type: 'SOCIAL' | 'BLOG', body: Record<string, unknown>) {
    if (type === 'SOCIAL') return socialBodySchema.parse(body) as Record<string, unknown>;
    const b = blogBodySchema.parse(body);
    const clean = { ...b, introduction: sanitizeHtml(b.introduction), conclusion: sanitizeHtml(b.conclusion), sections: b.sections.map((s) => ({ ...s, html: sanitizeHtml(s.html) })), faqs: b.faqs.map((f) => ({ question: htmlToText(f.question), answer: htmlToText(f.answer) })) };
    return clean as Record<string, unknown>;
  }

  private words(type: 'SOCIAL' | 'BLOG', body: Record<string, unknown>) {
    const text = type === 'BLOG' ? [body.introduction, ...((body.sections as Array<{ html: string }>) ?? []).map((s) => s.html), body.conclusion].join(' ') : String(body.caption ?? '');
    return htmlToText(text).split(/\s+/).filter(Boolean).length;
  }

  async assertRefs(actor: AiActor, refs: { campaignId?: string | null | undefined; audienceSegmentId?: string | null | undefined; productItemId?: string | null | undefined; strategyId?: string | null | undefined; researchIds?: string[] | undefined; collectionIds?: string[] | undefined }) {
    const org = actor.tenant.organizationId;
    const collections = [...new Set(refs.collectionIds ?? [])];
    if (collections.length && (await ContentCollectionModel.countDocuments({ organizationId: org, _id: { $in: collections.map((c) => new Types.ObjectId(c)) } })) !== collections.length) throw Errors.badRequest('Unknown collection');
    if (refs.campaignId && !(await CampaignModel.exists({ organizationId: org, _id: new Types.ObjectId(refs.campaignId) }))) throw Errors.badRequest('Unknown campaign');
    if (refs.audienceSegmentId && !(await AudienceSegmentModel.exists({ organizationId: org, _id: new Types.ObjectId(refs.audienceSegmentId), archivedAt: null }))) throw Errors.badRequest('Unknown audience segment');
    if (refs.productItemId && !(await BrainItemModel.exists({ organizationId: org, _id: new Types.ObjectId(refs.productItemId), archivedAt: null }))) throw Errors.badRequest('Unknown Marketing Brain item');
    if (refs.strategyId && !(await StrategyModel.exists({ organizationId: org, _id: new Types.ObjectId(refs.strategyId), ...documentAccess(actor.viewer) }))) throw Errors.badRequest('Unknown strategy');
    for (const r of refs.researchIds ?? []) if (!(await ResearchReportModel.exists({ organizationId: org, _id: new Types.ObjectId(r), ...documentAccess(actor.viewer) }))) throw Errors.badRequest('Unknown research report');
  }

  // ── Creation and generation ────────────────────────────────────────────

  async createManual(req: Request, actor: AiActor, input: ContentCreateInput & { briefId?: Types.ObjectId; evidence?: StoredSource[] }) {
    await this.assertRefs(actor, input);
    const body = this.emptyBody(input.type);
    const oid = (v: string | undefined) => (v ? new Types.ObjectId(v) : null);
    const [item] = await ContentItemModel.create([
      {
        organizationId: actor.tenant.organizationId,
        type: input.type,
        platform: input.platform,
        format: input.format,
        purpose: input.purpose,
        title: input.title,
        searchText: `${input.title} ${input.tags.join(' ')} ${input.objective ?? ''}`.toLowerCase(),
        language: input.language,
        tags: input.tags,
        campaignId: oid(input.campaignId),
        objective: input.objective ?? null,
        audience: input.audience ?? null,
        strategyId: oid(input.strategyId),
        audienceSegmentId: oid(input.audienceSegmentId),
        briefId: input.briefId ?? null,
        collectionIds: [...new Set(input.collectionIds ?? [])].map((c) => new Types.ObjectId(c)),
        // A draft from a brief keeps the brief's evidence snapshot as its provenance.
        evidence: input.evidence ?? [],
        ownerId: actor.userId!,
        createdBy: actor.userId!,
        body,
        status: 'DRAFT',
      },
    ]);
    const doc = item!.toObject();
    await ContentVersionModel.create([{ organizationId: doc.organizationId, contentId: doc._id, version: 0, reason: 'CREATED', title: doc.title, body, createdBy: actor.userId }]);
    await this.event(doc, 'CREATED', actor.userId, null, 'DRAFT', input.briefId ? 'Drafted from a brief' : null);
    await this.audit(req, AUDIT_ACTIONS.CONTENT_CREATE, doc, { manual: true, briefId: input.briefId ? String(input.briefId) : null });
    return doc;
  }

  /** Usage limit per member and day (in addition to the AI budgets and rate limits). */
  private async assertDailyCap(actor: AiActor) {
    const since = new Date(Date.now() - 86_400_000);
    const n = await ContentGenerationRunModel.countDocuments({ organizationId: actor.tenant.organizationId, requestedBy: actor.userId, createdAt: { $gte: since } });
    if (n >= CONTENT_LIMITS.maxGenerationsPerMemberPerDay) throw new AppError(429, 'RATE_LIMITED', `You have reached the limit of ${CONTENT_LIMITS.maxGenerationsPerMemberPerDay} content generations in 24 hours.`);
  }

  /** The item an earlier submit with the same client request id created (double-click / retry safety). */
  private async replay(actor: AiActor, clientRequestId: string | undefined) {
    if (!clientRequestId) return null;
    const since = new Date(Date.now() - CONTENT_LIMITS.idempotencyWindowMinutes * 60_000);
    const existing = await ContentItemModel.findOne({ organizationId: actor.tenant.organizationId, createdBy: actor.userId, 'inputs.clientRequestId': clientRequestId, createdAt: { $gte: since } }).lean<ContentItem>();
    if (!existing) return null;
    const item = await this.settle(existing);
    return { item: await this.dto(actor, item), taskId: item.generation?.taskId ? String(item.generation.taskId) : null, replayed: true };
  }

  /** Refuses up front (no content created) when no AI provider can run the content agent. */
  private async assertGenerator(actor: AiActor) {
    if (!has(actor.tenant, P.CONTENT_GENERATE) || !has(actor.tenant, P.AI_USE)) throw Errors.forbidden('You do not have permission to generate content');
    const a = await this.ai.orchestrator.availability(actor.tenant.organizationId, 'content', 'CONTENT_GENERATE');
    if (!a.ok) throw new AppError(409, 'CONFLICT', a.reason ?? 'Content generation is unavailable.');
  }

  private async startRun(req: Request, actor: AiActor, item: ContentItem, kind: 'GENERATE' | 'REGENERATE' | 'VARIATIONS', extra: { section?: string; instructions?: string | undefined; kinds?: string[] } = {}) {
    const [run] = await ContentGenerationRunModel.create([{ organizationId: item.organizationId, contentId: item._id, kind, section: extra.section ?? null, requestedBy: actor.userId! }]);
    const taskKind = kind === 'GENERATE' ? 'CONTENT_GENERATE' : kind === 'REGENERATE' ? 'CONTENT_REGENERATE' : 'CONTENT_VARIATIONS';
    try {
      const task = await this.ai.orchestrator.submit(req, actor, taskKind, { contentId: String(item._id), runId: String(run!._id), ...(extra.section && { section: extra.section }), ...(extra.instructions && { instructions: extra.instructions }), ...(extra.kinds && { kinds: extra.kinds }) });
      await Promise.all([
        ContentGenerationRunModel.updateOne({ _id: run!._id, organizationId: item.organizationId }, { $set: { taskId: task._id } }),
        ContentItemModel.updateOne({ _id: item._id, organizationId: item.organizationId }, { $set: { 'generation.taskId': task._id, 'generation.runId': run!._id } }),
      ]);
      await this.audit(req, AUDIT_ACTIONS.CONTENT_GENERATE, item, { kind, section: extra.section ?? null });
      return task;
    } catch (error) {
      const message = error instanceof AppError ? error.message : 'Generation could not be started.';
      await ContentGenerationRunModel.updateOne({ _id: run!._id, organizationId: item.organizationId }, { $set: { status: 'FAILED', error: message } });
      await ContentItemModel.updateOne({ _id: item._id, organizationId: item.organizationId }, { $set: { 'generation.status': 'FAILED', 'generation.error': message } });
      throw error;
    }
  }

  async generate(req: Request, actor: AiActor, type: 'SOCIAL' | 'BLOG', input: (SocialGenerateInput | BlogGenerateInput) & { brief?: { id: Types.ObjectId; title: string; objective: string; audience: string | null; keyMessages: string[]; cta: string | null; tone: string | null; notes: string | null; evidence: StoredSource[] } }, /** The objective step the new item belongs to, set at creation so its first generation already knows it. */ objectiveLink?: { objectiveId: Types.ObjectId; stepId: string }) {
    if (!has(actor.tenant, P.CONTENT_CREATE)) throw Errors.forbidden('You do not have permission to create content');
    const replayed = await this.replay(actor, input.clientRequestId);
    if (replayed) return replayed;
    await this.assertGenerator(actor);
    await this.assertDailyCap(actor);
    await this.assertRefs(actor, input);
    const { brief, ...rest } = input;
    const inputs = { ...rest, ...(brief && { keyMessages: brief.keyMessages, brief: { title: brief.title, objective: brief.objective, audience: brief.audience, keyMessages: brief.keyMessages, cta: brief.cta, tone: brief.tone, notes: brief.notes } }) };
    const platform: ContentPlatform = type === 'BLOG' ? 'BLOG' : (input as SocialGenerateInput).platform;
    const format: ContentFormat = type === 'BLOG' ? 'BLOG_ARTICLE' : (input as SocialGenerateInput).format;
    const title = input.title ?? input.topic.slice(0, 200);
    const [created] = await ContentItemModel.create([
      {
        organizationId: actor.tenant.organizationId,
        type,
        platform,
        format,
        purpose: input.purpose,
        title,
        searchText: title.toLowerCase(),
        language: input.language,
        campaignId: input.campaignId ? new Types.ObjectId(input.campaignId) : null,
        objective: brief?.objective ?? input.objective ?? null,
        audience: brief?.audience ?? input.audience ?? null,
        strategyId: input.strategyId ? new Types.ObjectId(input.strategyId) : null,
        audienceSegmentId: input.audienceSegmentId ? new Types.ObjectId(input.audienceSegmentId) : null,
        briefId: brief?.id ?? null,
        objectiveLink: objectiveLink ?? null,
        // The brief's evidence is the provenance until a generation succeeds (then its own sources are shown).
        evidence: brief?.evidence ?? [],
        ownerId: actor.userId!,
        createdBy: actor.userId!,
        body: this.emptyBody(type),
        inputs: inputs as unknown as Record<string, unknown>,
        generation: { status: 'PENDING', sources: [], notes: [] },
        status: 'DRAFT',
      },
    ]);
    const item = created!.toObject();
    await this.event(item, 'CREATED', actor.userId, null, 'DRAFT', brief ? `Created for AI generation from the brief “${brief.title}”` : 'Created for AI generation');
    const task = await this.startRun(req, actor, item, 'GENERATE');
    return { item: await this.dto(actor, await this.find(actor, String(item._id))), taskId: String(task._id) };
  }

  /** Marks a generation as pending with a compare-and-set (one generation per item at a time). */
  private async claimGeneration(actor: AiActor, item: ContentItem, version: number) {
    const claimed = await ContentItemModel.findOneAndUpdate(
      { _id: item._id, organizationId: item.organizationId, version, $or: [{ generation: null }, { 'generation.status': { $ne: 'PENDING' } }] },
      { $set: { generation: { ...(item.generation ?? { sources: [], notes: [] }), status: 'PENDING', error: null } } },
      { returnDocument: 'after' },
    ).lean<ContentItem>();
    if (!claimed) throw Errors.conflict('The content changed or a generation is already running. Reload and try again.');
    return claimed;
  }

  async regenerate(req: Request, actor: AiActor, id: string, input: { section: string; instructions?: string | undefined; version: number }) {
    const item = await this.find(actor, id, false);
    this.assertEdit(actor, item);
    await this.assertGenerator(actor);
    const social = !input.section.startsWith('section:') && !['seoTitle', 'metaDescription', 'introduction', 'faqs', 'conclusion', 'imageSuggestions'].includes(input.section);
    if ((item.type === 'SOCIAL') !== social && input.section !== 'cta') throw Errors.badRequest('This section does not exist for this content type');
    if (!item.inputs) throw Errors.conflict('Manually created content has no generation brief. Generate new content from a studio instead.');
    await this.assertDailyCap(actor);
    const claimed = await this.claimGeneration(actor, item, input.version);
    const task = await this.startRun(req, actor, claimed, 'REGENERATE', { section: input.section, instructions: input.instructions });
    return { item: await this.dto(actor, await this.find(actor, id)), taskId: String(task._id) };
  }

  /** Runs the full generation again for an editable item with a generation brief (e.g. after a failure). */
  async regenerateAll(req: Request, actor: AiActor, id: string, version: number) {
    const item = await this.find(actor, id, false);
    this.assertEdit(actor, item);
    await this.assertGenerator(actor);
    if (!item.inputs) throw Errors.conflict('Manually created content has no generation brief. Create a brief and generate from it instead.');
    await this.assertDailyCap(actor);
    const claimed = await this.claimGeneration(actor, item, version);
    const task = await this.startRun(req, actor, claimed, 'GENERATE');
    return { item: await this.dto(actor, await this.find(actor, id)), taskId: String(task._id) };
  }

  async variations(req: Request, actor: AiActor, id: string, input: { kinds: string[]; version: number }) {
    const item = await this.find(actor, id, false);
    if (item.type !== 'SOCIAL') throw Errors.badRequest('Variations are available for social content');
    this.assertEdit(actor, item);
    await this.assertGenerator(actor);
    if (!item.inputs) throw Errors.conflict('Manually created content has no generation brief.');
    await this.assertDailyCap(actor);
    const claimed = await this.claimGeneration(actor, item, input.version);
    const task = await this.startRun(req, actor, claimed, 'VARIATIONS', { kinds: input.kinds });
    return { item: await this.dto(actor, await this.find(actor, id)), taskId: String(task._id) };
  }

  // ── Editing, versions ──────────────────────────────────────────────────

  async update(req: Request, actor: AiActor, id: string, input: ContentUpdateInput) {
    const item = await this.find(actor, id, false);
    this.assertEdit(actor, item);
    await this.assertRefs(actor, { campaignId: input.campaignId, strategyId: input.strategyId, audienceSegmentId: input.audienceSegmentId, collectionIds: input.collectionIds });
    let body: Record<string, unknown> | undefined;
    try {
      body = input.body ? this.cleanBody(item.type, input.body) : undefined;
    } catch (error) {
      throw Errors.validation((error as { issues?: Array<{ path: Array<string | number>; message: string }> }).issues?.slice(0, 10).map((i) => ({ path: `body.${i.path.join('.')}`, message: i.message })) ?? [{ path: 'body', message: 'Invalid content' }]);
    }
    const title = input.title ?? item.title;
    const tags = input.tags ?? item.tags;
    const objective = input.objective !== undefined ? input.objective : item.objective;
    const ref = (v: string | null) => (v ? new Types.ObjectId(v) : null);
    const set: Record<string, unknown> = {
      title,
      tags,
      searchText: `${title} ${tags.join(' ')} ${objective ?? ''}`.toLowerCase(),
      ...(input.purpose && { purpose: input.purpose }),
      ...(input.campaignId !== undefined && { campaignId: ref(input.campaignId) }),
      ...(input.objective !== undefined && { objective: input.objective }),
      ...(input.audience !== undefined && { audience: input.audience }),
      ...(input.strategyId !== undefined && { strategyId: ref(input.strategyId) }),
      ...(input.audienceSegmentId !== undefined && { audienceSegmentId: ref(input.audienceSegmentId) }),
      ...(input.collectionIds && { collectionIds: [...new Set(input.collectionIds)].map((c) => new Types.ObjectId(c)) }),
      ...(body && { body, wordCount: this.words(item.type, body) }),
    };
    const updated = await ContentItemModel.findOneAndUpdate({ _id: item._id, organizationId: item.organizationId, version: input.version }, { $set: set, $inc: { version: 1 } }, { returnDocument: 'after' }).lean<ContentItem>();
    if (!updated) throw Errors.conflict('The content was changed elsewhere (another tab, editor or generation). Reload to continue.');
    // Autosaves keep the latest text; manual saves create a version and a history entry.
    if (!input.autosave) {
      await ContentVersionModel.create([{ organizationId: updated.organizationId, contentId: updated._id, version: updated.version, reason: 'MANUAL_SAVE', title: updated.title, body: updated.body, createdBy: actor.userId }]);
      await this.event(updated, 'EDITED', actor.userId, updated.status, updated.status);
      await this.audit(req, AUDIT_ACTIONS.CONTENT_UPDATE, updated, { fields: Object.keys(input).filter((k) => !['version', 'autosave'].includes(k)) });
    }
    return updated;
  }

  async versions(actor: AiActor, id: string): Promise<ContentVersionDto[]> {
    const item = await this.find(actor, id);
    const rows = await ContentVersionModel.find({ organizationId: item.organizationId, contentId: item._id }).sort({ createdAt: -1 }).limit(100).lean<ContentVersion[]>();
    const user = await this.users(rows.map((r) => r.createdBy));
    return rows.map((v) => ({ id: String(v._id), version: v.version, reason: v.reason, title: v.title, body: v.body, createdBy: user(v.createdBy), createdAt: v.createdAt.toISOString() }));
  }

  async restoreVersion(req: Request, actor: AiActor, id: string, versionId: string, version: number) {
    const item = await this.find(actor, id, false);
    this.assertEdit(actor, item);
    const v = await ContentVersionModel.findOne({ organizationId: item.organizationId, contentId: item._id, _id: new Types.ObjectId(versionId) }).lean<ContentVersion>();
    if (!v) throw Errors.notFound('Version');
    const updated = await ContentItemModel.findOneAndUpdate({ _id: item._id, organizationId: item.organizationId, version }, { $set: { title: v.title, body: v.body, wordCount: this.words(item.type, v.body) }, $inc: { version: 1 } }, { returnDocument: 'after' }).lean<ContentItem>();
    if (!updated) throw Errors.conflict('The content changed. Reload and try again.');
    await ContentVersionModel.create([{ organizationId: item.organizationId, contentId: item._id, version: updated.version, reason: 'RESTORE', title: v.title, body: v.body, createdBy: actor.userId }]);
    await this.event(updated, 'VERSION_RESTORED', actor.userId, updated.status, updated.status, `Restored version ${v.version}`);
    await this.audit(req, AUDIT_ACTIONS.CONTENT_VERSION_RESTORE, updated, { restoredVersion: v.version });
    return updated;
  }

  async history(actor: AiActor, id: string): Promise<ContentReviewEventDto[]> {
    const item = await this.find(actor, id);
    const rows = await ContentReviewModel.find({ organizationId: item.organizationId, contentId: item._id }).sort({ at: 1, _id: 1 }).limit(300).lean();
    const user = await this.users(rows.map((r) => r.actorId));
    return rows.map((r) => ({ event: r.event, fromStatus: r.fromStatus, toStatus: r.toStatus, note: r.note, actor: user(r.actorId), at: r.at.toISOString() }));
  }

  // ── Review workflow ────────────────────────────────────────────────────

  async review(req: Request, actor: AiActor, id: string, input: { action: ContentAction; note?: string | undefined; publishedUrl?: string | undefined; publishedAt?: string | undefined; version: number }) {
    const item = await this.find(actor, id, false);
    const t = CONTENT_TRANSITIONS[input.action];
    if (input.action === 'submit') {
      if (!has(actor.tenant, P.CONTENT_UPDATE) || (!this.isOwner(actor, item) && !has(actor.tenant, P.CONTENT_MANAGE))) throw Errors.forbidden('Only the owner can submit this content');
      if (item.generation?.status === 'PENDING') throw Errors.conflict('Generation is still running.');
    } else if (input.action === 'reopen') {
      if (!has(actor.tenant, P.CONTENT_APPROVE) && !has(actor.tenant, P.CONTENT_MANAGE)) throw Errors.forbidden('You cannot reopen approved content');
    } else if (input.action === 'record_publication') {
      if (!has(actor.tenant, P.CONTENT_SCHEDULE)) throw Errors.forbidden('You cannot record publications');
    } else if (!has(actor.tenant, P.CONTENT_APPROVE)) throw Errors.forbidden('You do not have permission to review content');
    if (!t.from.includes(item.status)) throw Errors.conflict(`“${CONTENT_ACTION_LABELS[input.action]}” is not available for content that is ${CONTENT_STATUS_LABELS[item.status].toLowerCase()}.`);
    if ((input.action === 'reject' || input.action === 'request_changes') && !input.note) throw Errors.badRequest('Add a note explaining what should change');
    if (input.action === 'record_publication') await this.assertSourceApproved(item);
    const set: Record<string, unknown> = { status: t.to };
    if (input.action === 'reopen') set.schedule = null;
    if (input.action === 'record_publication') {
      const today = todayIn(actor.tenant.organization.timezone || 'UTC');
      const publishedAt = input.publishedAt ?? item.schedule?.date ?? today;
      if (publishedAt > today) throw Errors.badRequest('The publication date cannot be in the future. Schedule the content instead.');
      set.publication = { publishedAt, url: input.publishedUrl ?? null, recordedAt: new Date(), recordedBy: actor.userId, method: 'MANUAL_RECORD' };
    }
    const updated = await ContentItemModel.findOneAndUpdate({ _id: item._id, organizationId: item.organizationId, status: item.status, version: input.version }, { $set: set, $inc: { version: 1 } }, { returnDocument: 'after' }).lean<ContentItem>();
    if (!updated) throw Errors.conflict('The content changed. Reload and review it again.');
    if (input.action === 'reopen') await ContentCalendarEntryModel.deleteOne({ organizationId: item.organizationId, contentId: item._id });
    const event: ContentReviewEvent = ({ submit: 'SUBMITTED', approve: 'APPROVED', reject: 'REJECTED', request_changes: 'CHANGES_REQUESTED', reopen: 'REOPENED', record_publication: 'PUBLISHED' } as const)[input.action];
    const note = input.action === 'record_publication' ? [`Published outside the platform on ${updated.publication!.publishedAt}`, updated.publication!.url, input.note].filter(Boolean).join(' · ') : (input.note ?? null);
    await this.event(updated, event, actor.userId, item.status, t.to, note);
    await this.audit(req, input.action === 'record_publication' ? AUDIT_ACTIONS.CONTENT_PUBLICATION_RECORD : AUDIT_ACTIONS.CONTENT_REVIEW, updated, { action: input.action, from: item.status, to: t.to });
    if (input.action === 'record_publication') await emitIntelligenceEvent(item.organizationId, 'content.published', `Published: ${updated.title}`.slice(0, 200), { type: 'ContentItem', id: String(item._id) }).catch(() => undefined);
    await this.statusChanged(actor, updated);
    return updated;
  }

  async comment(req: Request, actor: AiActor, id: string, text: string) {
    const item = await this.find(actor, id);
    if (!has(actor.tenant, P.CONTENT_UPDATE) && !has(actor.tenant, P.CONTENT_APPROVE)) throw Errors.forbidden('You cannot comment on content');
    await this.event(item, 'COMMENT', actor.userId, null, null, text);
    await this.audit(req, AUDIT_ACTIONS.CONTENT_REVIEW, item, { action: 'comment' });
  }

  // ── Scheduling (internal calendar only) ────────────────────────────────

  async schedule(req: Request, actor: AiActor, id: string, input: { date: string; time?: string | undefined; timezone: string; version: number }) {
    if (!has(actor.tenant, P.CONTENT_SCHEDULE)) throw Errors.forbidden('You cannot schedule content');
    const item = await this.find(actor, id, false);
    if (!['APPROVED', 'SCHEDULED'].includes(item.status)) throw Errors.conflict('Only approved content can be scheduled.');
    await this.assertSourceApproved(item);
    const schedule = { date: input.date, time: input.time ?? null, timezone: input.timezone };
    const updated = await ContentItemModel.findOneAndUpdate({ _id: item._id, organizationId: item.organizationId, version: input.version }, { $set: { status: 'SCHEDULED', schedule }, $inc: { version: 1 } }, { returnDocument: 'after' }).lean<ContentItem>();
    if (!updated) throw Errors.conflict('The content changed. Reload and try again.');
    await ContentCalendarEntryModel.findOneAndUpdate(
      { organizationId: item.organizationId, contentId: item._id },
      { $set: { title: updated.title, platform: updated.platform, format: updated.format, date: input.date, time: input.time ?? null, timezone: input.timezone, campaignId: updated.campaignId }, $setOnInsert: { organizationId: item.organizationId, contentId: item._id, createdBy: actor.userId }, $inc: { version: 1 } },
      { upsert: true },
    );
    await this.event(updated, 'SCHEDULED', actor.userId, item.status, 'SCHEDULED', `${input.date}${input.time ? ` ${input.time}` : ''} ${input.timezone} (internal calendar)`);
    await this.audit(req, AUDIT_ACTIONS.CONTENT_SCHEDULE, updated, { date: input.date });
    return updated;
  }

  async unschedule(req: Request, actor: AiActor, id: string) {
    if (!has(actor.tenant, P.CONTENT_SCHEDULE)) throw Errors.forbidden('You cannot schedule content');
    const item = await this.find(actor, id, false);
    if (item.status !== 'SCHEDULED') throw Errors.conflict('The content is not scheduled.');
    const updated = await ContentItemModel.findOneAndUpdate({ _id: item._id, organizationId: item.organizationId, status: 'SCHEDULED' }, { $set: { status: 'APPROVED', schedule: null }, $inc: { version: 1 } }, { returnDocument: 'after' }).lean<ContentItem>();
    await ContentCalendarEntryModel.deleteOne({ organizationId: item.organizationId, contentId: item._id });
    await this.event(updated!, 'UNSCHEDULED', actor.userId, 'SCHEDULED', 'APPROVED');
    await this.audit(req, AUDIT_ACTIONS.CONTENT_SCHEDULE, updated!, { unscheduled: true });
    return updated!;
  }

  // ── Archive, restore, duplicate ────────────────────────────────────────

  async archive(req: Request, actor: AiActor, id: string) {
    const item = await this.find(actor, id, false);
    if (!has(actor.tenant, P.CONTENT_DELETE) || (!this.isOwner(actor, item) && !has(actor.tenant, P.CONTENT_MANAGE))) throw Errors.forbidden('You cannot archive this content');
    const updated = await ContentItemModel.findOneAndUpdate({ _id: item._id, organizationId: item.organizationId, archivedAt: null }, { $set: { archivedAt: new Date(), statusBeforeArchive: item.status, status: 'ARCHIVED', schedule: null }, $inc: { version: 1 } }, { returnDocument: 'after' }).lean<ContentItem>();
    if (!updated) throw Errors.conflict('Already archived.');
    await ContentCalendarEntryModel.deleteOne({ organizationId: item.organizationId, contentId: item._id });
    await this.event(updated, 'ARCHIVED', actor.userId, item.status, 'ARCHIVED');
    await this.audit(req, AUDIT_ACTIONS.CONTENT_ARCHIVE, updated);
    await this.statusChanged(actor, updated);
    return updated;
  }

  async restore(req: Request, actor: AiActor, id: string) {
    const item = await this.find(actor, id);
    if (!item.archivedAt) throw Errors.conflict('The content is not archived.');
    if (!has(actor.tenant, P.CONTENT_DELETE) || (!this.isOwner(actor, item) && !has(actor.tenant, P.CONTENT_MANAGE))) throw Errors.forbidden('You cannot restore this content');
    // A scheduled item lost its calendar slot when archived: it comes back approved.
    const status: ContentStatus = item.statusBeforeArchive === 'SCHEDULED' ? 'APPROVED' : (item.statusBeforeArchive ?? 'DRAFT');
    const updated = await ContentItemModel.findOneAndUpdate({ _id: item._id, organizationId: item.organizationId, archivedAt: { $ne: null } }, { $set: { archivedAt: null, status, statusBeforeArchive: null }, $inc: { version: 1 } }, { returnDocument: 'after' }).lean<ContentItem>();
    await this.event(updated!, 'RESTORED', actor.userId, 'ARCHIVED', status);
    await this.audit(req, AUDIT_ACTIONS.CONTENT_RESTORE, updated!);
    return updated!;
  }

  async duplicate(req: Request, actor: AiActor, id: string) {
    if (!has(actor.tenant, P.CONTENT_CREATE)) throw Errors.forbidden('You cannot create content');
    const item = await this.find(actor, id);
    const title = `Copy of ${item.title}`.slice(0, 200);
    const { clientRequestId: _c, ...inputs } = (item.inputs ?? {}) as Record<string, unknown>;
    const [copy] = await ContentItemModel.create([
      {
        organizationId: item.organizationId,
        type: item.type,
        platform: item.platform,
        format: item.format,
        purpose: item.purpose,
        title,
        searchText: `${title} ${item.tags.join(' ')} ${item.objective ?? ''}`.toLowerCase(),
        language: item.language,
        tags: item.tags,
        campaignId: item.campaignId,
        // Lineage and evidence travel with the copy; publication and schedule do not.
        objective: item.objective ?? null,
        audience: item.audience ?? null,
        strategyId: item.strategyId ?? null,
        audienceSegmentId: item.audienceSegmentId ?? null,
        briefId: item.briefId ?? null,
        collectionIds: item.collectionIds ?? [],
        ownerId: actor.userId!,
        createdBy: actor.userId!,
        body: item.body,
        inputs: item.inputs ? inputs : null,
        generation: item.generation?.status === 'SUCCEEDED' ? item.generation : null,
        status: 'DRAFT',
        wordCount: item.wordCount,
      },
    ]);
    const doc = copy!.toObject();
    await ContentVersionModel.create([{ organizationId: doc.organizationId, contentId: doc._id, version: 0, reason: 'CREATED', title, body: doc.body, createdBy: actor.userId }]);
    await this.event(doc, 'DUPLICATED', actor.userId, null, 'DRAFT', `Duplicated from ${item.title}`);
    await this.audit(req, AUDIT_ACTIONS.CONTENT_DUPLICATE, doc, { from: String(item._id) });
    return doc;
  }

  // ── Library ────────────────────────────────────────────────────────────

  async library(actor: AiActor, q: ContentLibraryQuery) {
    const filter: Record<string, unknown> = { organizationId: actor.tenant.organizationId, archivedAt: q.archived ? { $ne: null } : null };
    if (q.type) filter.type = q.type;
    if (q.platform) filter.platform = q.platform;
    if (q.format) filter.format = q.format;
    if (q.status) filter.status = q.status;
    if (q.campaignId) filter.campaignId = new Types.ObjectId(q.campaignId);
    if (q.ownerId) filter.ownerId = new Types.ObjectId(q.ownerId);
    if (q.tag) filter.tags = q.tag;
    if (q.collectionId) filter.collectionIds = new Types.ObjectId(q.collectionId);
    if (q.briefId) filter.briefId = new Types.ObjectId(q.briefId);
    if (q.strategyId) filter.strategyId = new Types.ObjectId(q.strategyId);
    if (q.objectiveId) filter['objectiveLink.objectiveId'] = new Types.ObjectId(q.objectiveId);
    if (q.q) filter.searchText = { $regex: escapeRegex(q.q.toLowerCase()) };
    const sort: Record<string, 1 | -1> = q.sort === 'title' ? { title: 1 } : q.sort === 'created' ? { createdAt: -1 } : { updatedAt: -1 };
    const [items, total] = await Promise.all([ContentItemModel.find(filter, { body: 0, inputs: 0 }).sort(sort).skip((q.page - 1) * q.limit).limit(q.limit).lean<ContentItem[]>(), ContentItemModel.countDocuments(filter)]);
    return { items: await this.listDtos(actor, items), total, page: q.page, limit: q.limit };
  }

  // ── Calendar ───────────────────────────────────────────────────────────

  private async entryDtos(actor: AiActor, entries: ContentCalendarEntry[]): Promise<CalendarEntryDto[]> {
    const contentIds = entries.map((e) => e.contentId).filter(Boolean) as Types.ObjectId[];
    const [items, campaign] = await Promise.all([contentIds.length ? ContentItemModel.find({ organizationId: actor.tenant.organizationId, _id: { $in: contentIds } }, { title: 1, status: 1 }).lean() : [], this.campaigns(actor, entries.map((e) => e.campaignId))]);
    return entries.map((e) => {
      const c = e.contentId ? items.find((i) => i._id.equals(e.contentId!)) : undefined;
      return { id: String(e._id), title: e.title, platform: e.platform, format: e.format, date: e.date, time: e.time, timezone: e.timezone, notes: e.notes, content: c ? { id: String(c._id), status: c.status, title: c.title } : null, campaign: campaign(e.campaignId), kind: e.contentId ? 'CONTENT' : 'PLAN', version: e.version };
    });
  }

  async calendar(actor: AiActor, q: { from: string; to: string; platform?: ContentPlatform | undefined; format?: ContentFormat | undefined; status?: ContentStatus | undefined; campaignId?: string | undefined }) {
    const filter: Record<string, unknown> = { organizationId: actor.tenant.organizationId, date: { $gte: q.from, $lte: q.to } };
    if (q.platform) filter.platform = q.platform;
    if (q.format) filter.format = q.format;
    if (q.campaignId) filter.campaignId = new Types.ObjectId(q.campaignId);
    let entries = await ContentCalendarEntryModel.find(filter).sort({ date: 1, time: 1 }).limit(500).lean<ContentCalendarEntry[]>();
    let dtos = await this.entryDtos(actor, entries);
    if (q.status) dtos = dtos.filter((d) => d.content?.status === q.status);
    entries = [];
    // Drafts / approvals without a date are listed for planning.
    const unscheduled = await ContentItemModel.find({ organizationId: actor.tenant.organizationId, archivedAt: null, status: { $in: ['DRAFT', 'PENDING_REVIEW', 'CHANGES_REQUESTED', 'APPROVED'] }, ...(q.platform && { platform: q.platform }), ...(q.format && { format: q.format }), ...(q.status && { status: q.status }) }, { body: 0, inputs: 0 }).sort({ updatedAt: -1 }).limit(50).lean<ContentItem[]>();
    return { entries: dtos, unscheduled: await this.listDtos(actor, unscheduled) };
  }

  async createPlan(req: Request, actor: AiActor, input: { title: string; platform: ContentPlatform; format: ContentFormat; date: string; time?: string | undefined; notes?: string | undefined; campaignId?: string | undefined }) {
    if (!has(actor.tenant, P.CONTENT_SCHEDULE)) throw Errors.forbidden('You cannot plan content');
    if (!PLATFORM_RULES[input.platform].formats.includes(input.format)) throw Errors.badRequest('This format is not supported on this platform');
    await this.assertRefs(actor, { campaignId: input.campaignId });
    const settings = await this.context.settings(actor.tenant.organizationId);
    const [e] = await ContentCalendarEntryModel.create([{ organizationId: actor.tenant.organizationId, contentId: null, title: input.title, platform: input.platform, format: input.format, date: input.date, time: input.time ?? null, timezone: settings?.timezone ?? 'UTC', notes: input.notes ?? null, campaignId: input.campaignId ? new Types.ObjectId(input.campaignId) : null, createdBy: actor.userId! }]);
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.CONTENT_SCHEDULE, resourceType: 'ContentCalendarEntry', resourceId: e!._id, metadata: { plan: true, date: input.date } });
    return (await this.entryDtos(actor, [e!.toObject()]))[0]!;
  }

  /** Drag-and-drop: move an entry (and its content's internal schedule) to another day. */
  async moveEntry(req: Request, actor: AiActor, id: string, input: { date: string; time?: string | null | undefined; version: number }) {
    if (!has(actor.tenant, P.CONTENT_SCHEDULE)) throw Errors.forbidden('You cannot reschedule content');
    const set = { date: input.date, ...(input.time !== undefined && { time: input.time }) };
    const e = await ContentCalendarEntryModel.findOneAndUpdate({ _id: new Types.ObjectId(id), organizationId: actor.tenant.organizationId, version: input.version }, { $set: set, $inc: { version: 1 } }, { returnDocument: 'after' }).lean<ContentCalendarEntry>();
    if (!e) {
      if (await ContentCalendarEntryModel.exists({ _id: new Types.ObjectId(id), organizationId: actor.tenant.organizationId })) throw Errors.conflict('The calendar changed. Reload and try again.');
      throw Errors.notFound('Calendar entry');
    }
    if (e.contentId) {
      await ContentItemModel.updateOne({ _id: e.contentId, organizationId: actor.tenant.organizationId }, { $set: { 'schedule.date': e.date, 'schedule.time': e.time }, $inc: { version: 1 } });
      await this.event({ _id: e.contentId, organizationId: actor.tenant.organizationId }, 'SCHEDULED', actor.userId, 'SCHEDULED', 'SCHEDULED', `Moved to ${e.date}${e.time ? ` ${e.time}` : ''} (internal calendar)`);
    }
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.CONTENT_SCHEDULE, resourceType: 'ContentCalendarEntry', resourceId: e._id, metadata: { moved: true, date: e.date } });
    return (await this.entryDtos(actor, [e]))[0]!;
  }

  async deletePlan(req: Request, actor: AiActor, id: string) {
    if (!has(actor.tenant, P.CONTENT_SCHEDULE)) throw Errors.forbidden('You cannot change the calendar');
    const r = await ContentCalendarEntryModel.deleteOne({ _id: new Types.ObjectId(id), organizationId: actor.tenant.organizationId, contentId: null });
    if (!r.deletedCount) throw Errors.notFound('Planned entry (scheduled content is unscheduled from the content itself)');
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.CONTENT_SCHEDULE, resourceType: 'ContentCalendarEntry', resourceId: id, metadata: { deleted: true } });
  }

  /**
   * Planning suggestion from the organization's cadence settings, approved but unscheduled
   * content, strategy themes and audience segments. It spaces posts evenly; it does not claim to
   * know optimal posting times (no organic engagement data is integrated).
   */
  async plan(actor: AiActor, q: { from: string; weeks: number }): Promise<CalendarPlanDto> {
    const org = actor.tenant.organizationId;
    const settings = await this.context.settings(org);
    const cadence = settings?.cadence ?? {};
    const basis = ['Posting cadence from Content Settings (posts per week per platform).', 'Approved content that is not yet scheduled is placed first.', 'Days are spaced evenly; no optimal posting times are claimed because no organic engagement data is integrated.'];
    const platforms = (Object.entries(cadence) as Array<[ContentPlatform, number]>).filter(([, n]) => n > 0);
    if (!platforms.length) return { basis: [...basis, 'Set a cadence in Content Settings to get a plan.'], suggestions: [] };
    const approved = await ContentItemModel.find({ organizationId: org, archivedAt: null, status: 'APPROVED' }, { title: 1, platform: 1, format: 1 }).sort({ updatedAt: 1 }).limit(100).lean();
    const strategy = has(actor.tenant, P.AI_READ) ? await StrategyModel.findOne({ organizationId: org, status: 'ACCEPTED', ...documentAccess(actor.viewer) }).sort({ updatedAt: -1 }).lean() : null;
    const themes = ((strategy?.content as { campaignThemes?: Array<{ theme: string }> } | undefined)?.campaignThemes ?? []).map((t) => t.theme);
    if (themes.length) basis.push(`Themes rotate through the accepted strategy “${strategy!.title}”.`);
    const existing = await ContentCalendarEntryModel.find({ organizationId: org, date: { $gte: q.from, $lte: addDays(q.from, q.weeks * 7 - 1) } }, { date: 1, platform: 1 }).lean();
    const suggestions: CalendarPlanDto['suggestions'] = [];
    let themeIdx = 0;
    for (const [platform, perWeek] of platforms) {
      const pool = approved.filter((a) => a.platform === platform);
      for (let w = 0; w < q.weeks; w += 1) {
        const taken = existing.filter((e) => e.platform === platform && e.date >= addDays(q.from, w * 7) && e.date <= addDays(q.from, w * 7 + 6)).length;
        for (let k = taken; k < perWeek; k += 1) {
          const date = addDays(q.from, w * 7 + Math.floor((k * 7) / perWeek));
          const item = pool.shift();
          const theme = themes.length ? themes[themeIdx++ % themes.length]! : null;
          suggestions.push({ date, platform, format: item?.format ?? PLATFORM_RULES[platform].formats[0]!, title: item?.title ?? (theme ? `Content on “${theme}”` : 'Open slot'), contentId: item ? String(item._id) : null, reason: item ? 'Approved content not yet scheduled' : theme ? 'Strategy theme rotation' : 'Cadence slot' });
        }
      }
    }
    return { basis, suggestions: suggestions.sort((a, b) => a.date.localeCompare(b.date)).slice(0, 100) };
  }

  // ── Assets ─────────────────────────────────────────────────────────────

  private assetDto(a: ContentAsset, user: (id: Types.ObjectId | null | undefined) => { id: string; name: string } | null): ContentAssetDto {
    return {
      id: String(a._id),
      contentId: String(a.contentId),
      kind: a.kind,
      status: a.status,
      prompt: a.prompt,
      purpose: a.purpose,
      provider: a.provider,
      model: a.model ?? null,
      size: a.size ?? '1024x1024',
      fileUrl: a.storageKey ? `/content-studio/assets/${a._id}/file` : null,
      mimeType: a.mimeType ?? null,
      placeholder: Boolean(a.placeholder),
      variantOf: a.variantOf ? String(a.variantOf) : null,
      error: a.error ?? null,
      generatedAt: iso(a.generatedAt),
      approved: a.approvedAt ? { by: user(a.approvedBy), at: a.approvedAt.toISOString() } : null,
      createdBy: user(a.createdBy),
      createdAt: a.createdAt.toISOString(),
    };
  }

  /** Images whose generation was interrupted (process restart) are shown as failed. */
  private async settleAssets(org: Types.ObjectId) {
    await ContentAssetModel.updateMany({ organizationId: org, status: 'PENDING', generationStartedAt: { $lt: new Date(Date.now() - 10 * 60_000) } }, { $set: { status: 'FAILED', error: 'The generation was interrupted. Try again.' } });
  }

  async mediaStatus(actor: AiActor) {
    const image = await imageFor(this.ctx, actor.tenant.organizationId);
    const allowed = has(actor.tenant, P.MEDIA_GENERATE);
    return {
      image: image
        ? { available: allowed, provider: image.id, model: image.model, placeholder: image.placeholder, reason: allowed ? null : 'Your role cannot generate media.' }
        : { available: false, provider: null, model: null, placeholder: false, reason: 'No image generation provider is configured (Settings → Integrations → Image generation). Prompts are saved for a designer or an external tool.' },
      monthlyImageLimit: this.ctx.config.media.monthlyImageLimit,
    };
  }

  async assets(actor: AiActor, contentId: string) {
    const item = await this.find(actor, contentId);
    await this.settleAssets(item.organizationId);
    const rows = await ContentAssetModel.find({ organizationId: item.organizationId, contentId: item._id, archivedAt: null }).sort({ createdAt: -1 }).limit(50).lean<ContentAsset[]>();
    const user = await this.users(rows.flatMap((r) => [r.createdBy, r.approvedBy]));
    const status = await this.mediaStatus(actor);
    return { items: rows.map((a) => this.assetDto(a, user)), media: status, note: status.image.reason };
  }

  /** The images of an objective's content are part of what its reviewer sees: they are locked with it. */
  private assertAssetsOpen(item: Pick<ContentItem, 'objectiveLink' | 'status' | 'archivedAt'> | null) {
    if (item?.objectiveLink && !item.archivedAt && !EDITABLE_CONTENT_STATUSES.includes(item.status)) throw Errors.conflict('This content belongs to an objective and is in review or approved. Reopen it before changing its images.');
  }

  private async assertAssetContentOpen(org: Types.ObjectId, contentId: Types.ObjectId | null | undefined) {
    if (contentId) this.assertAssetsOpen(await ContentItemModel.findOne({ _id: contentId, organizationId: org }, { objectiveLink: 1, status: 1, archivedAt: 1 }).lean<ContentItem>());
  }

  async createAsset(req: Request, actor: AiActor, contentId: string, input: { kind: 'IMAGE' | 'VIDEO'; prompt: string; purpose?: string | undefined; size?: string | undefined }) {
    if (!has(actor.tenant, P.CONTENT_ASSETS_MANAGE)) throw Errors.forbidden('You cannot manage creative assets');
    const item = await this.find(actor, contentId, false);
    this.assertAssetsOpen(item);
    const [a] = await ContentAssetModel.create([{ organizationId: item.organizationId, contentId: item._id, kind: input.kind, status: 'PROMPT_ONLY', prompt: input.prompt, purpose: input.purpose ?? null, size: input.size ?? '1024x1024', createdBy: actor.userId! }]);
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.CONTENT_ASSET, resourceType: 'ContentAsset', resourceId: a!._id, metadata: { kind: input.kind, contentId } });
    const user = await this.users([actor.userId]);
    return this.assetDto(a!.toObject(), user);
  }

  /** Brand-aware image prompt: the member's prompt plus brand guidelines and safety rules. */
  private async imagePrompt(org: Types.ObjectId, prompt: string) {
    const s = await this.context.settings(org);
    return [
      prompt,
      s?.imageStyle ? `Visual style: ${s.imageStyle}.` : '',
      s?.brandColors?.length ? `Use the brand colour palette ${s.brandColors.join(', ')}.` : '',
      s?.typography ? `Typography direction: ${s.typography}.` : '',
      'Do not draw logos, brand marks or trademarks; do not add text that states prices, statistics, rankings or claims. Leave space for the official logo to be added by a designer.',
    ]
      .filter(Boolean)
      .join(' ');
  }

  /** Background media jobs in flight (awaited by tests and graceful shutdown). */
  readonly pendingMedia = new Set<Promise<void>>();
  async settleMedia() {
    await Promise.all([...this.pendingMedia]);
  }

  /**
   * Generates (or regenerates / varies) an image for an asset with the configured provider.
   * Runs in the background; the asset is PENDING until stored. Monthly per-organization limit,
   * media:generate permission and per-member rate limits apply. Never marks anything approved.
   */
  async generateAsset(req: Request, actor: AiActor, assetId: string, input: { variation: boolean; prompt?: string | undefined }) {
    if (!has(actor.tenant, P.CONTENT_ASSETS_MANAGE) || !has(actor.tenant, P.MEDIA_GENERATE)) throw Errors.forbidden('You cannot generate media');
    const org = actor.tenant.organizationId;
    if (!Types.ObjectId.isValid(assetId)) throw Errors.notFound('Asset');
    const source = await ContentAssetModel.findOne({ _id: new Types.ObjectId(assetId), organizationId: org, archivedAt: null }).lean<ContentAsset>();
    if (!source) throw Errors.notFound('Asset');
    if (source.kind !== 'IMAGE') throw new AppError(409, 'CONFLICT', 'Videos are produced in Video Production, not generated as single assets.');
    await this.assertAssetContentOpen(org, source.contentId);
    const provider = await imageFor(this.ctx, org);
    if (!provider) throw new AppError(409, 'CONFLICT', (await this.mediaStatus(actor)).image.reason ?? 'Image generation is unavailable.');
    const storage = await storageFor(this.ctx, org);
    const now = new Date();
    const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const used = await ContentAssetModel.countDocuments({ organizationId: org, kind: 'IMAGE', generationStartedAt: { $gte: monthStart }, status: { $in: ['PENDING', 'GENERATED'] } });
    if (used >= this.ctx.config.media.monthlyImageLimit) throw new AppError(429, 'RATE_LIMITED', `The monthly image limit (${this.ctx.config.media.monthlyImageLimit}) for this organization is reached.`);
    const prompt = input.prompt ?? source.prompt;
    let target: ContentAsset;
    if (input.variation) {
      const [v] = await ContentAssetModel.create([{ organizationId: org, contentId: source.contentId, kind: 'IMAGE', status: 'PENDING', prompt, purpose: source.purpose, size: source.size, variantOf: source.variantOf ?? source._id, generationStartedAt: now, createdBy: actor.userId! }]);
      target = v!.toObject();
    } else {
      const claimed = await ContentAssetModel.findOneAndUpdate({ _id: source._id, organizationId: org, status: { $ne: 'PENDING' } }, { $set: { status: 'PENDING', prompt, error: null, generationStartedAt: now, approvedBy: null, approvedAt: null } }, { returnDocument: 'after' }).lean<ContentAsset>();
      if (!claimed) throw Errors.conflict('This image is already being generated.');
      target = claimed;
    }
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.MEDIA_GENERATE, resourceType: 'ContentAsset', resourceId: target._id, metadata: { provider: provider.id, model: provider.model, variation: input.variation } });
    const fullPrompt = await this.imagePrompt(org, prompt);
    const job = (async () => {
      try {
        const out = await provider.generate({ prompt: fullPrompt, size: (target.size || '1024x1024') as '1024x1024' });
        const ext = out.mimeType === 'image/png' ? 'png' : out.mimeType === 'image/svg+xml' ? 'svg' : 'bin';
        const key = `${String(org)}/images/${String(target._id)}-${Date.now()}.${ext}`;
        await storage.put(key, out.data, out.mimeType);
        const previous = target.storageKey;
        await ContentAssetModel.updateOne({ _id: target._id, organizationId: org }, { $set: { status: 'GENERATED', storageKey: key, mimeType: out.mimeType, bytes: out.data.length, provider: provider.id, model: provider.model, placeholder: provider.placeholder, generatedAt: new Date(), error: null } });
        if (previous && previous !== key) await storage.delete(previous).catch(() => undefined);
      } catch (error) {
        await ContentAssetModel.updateOne({ _id: target._id, organizationId: org }, { $set: { status: 'FAILED', error: error instanceof AppError ? error.message : 'Image generation failed.' } }).catch(() => undefined);
        this.ctx.logger.warn({ assetId: String(target._id), reason: error instanceof AppError ? error.message : 'unexpected' }, 'Image generation failed');
      }
    })();
    this.pendingMedia.add(job);
    void job.finally(() => this.pendingMedia.delete(job));
    const user = await this.users([actor.userId]);
    return this.assetDto({ ...target, status: 'PENDING' }, user);
  }

  async approveAsset(req: Request, actor: AiActor, assetId: string) {
    if (!has(actor.tenant, P.CONTENT_APPROVE)) throw Errors.forbidden('You cannot approve media');
    const a = await ContentAssetModel.findOneAndUpdate({ _id: new Types.ObjectId(assetId), organizationId: actor.tenant.organizationId, status: 'GENERATED', archivedAt: null }, { $set: { approvedBy: actor.userId, approvedAt: new Date() } }, { returnDocument: 'after' }).lean<ContentAsset>();
    if (!a) throw Errors.conflict('Only a generated image can be approved.');
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.CONTENT_ASSET, resourceType: 'ContentAsset', resourceId: a._id, metadata: { approved: true } });
    return this.assetDto(a, await this.users([a.createdBy, a.approvedBy]));
  }

  /** The stored file of an asset (organization-scoped; only via the authenticated API). */
  async assetFile(actor: AiActor, assetId: string) {
    if (!Types.ObjectId.isValid(assetId)) throw Errors.notFound('Asset');
    const a = await ContentAssetModel.findOne({ _id: new Types.ObjectId(assetId), organizationId: actor.tenant.organizationId }, { storageKey: 1 }).lean();
    if (!a?.storageKey) throw Errors.notFound('Asset file');
    const file = await (await storageFor(this.ctx, actor.tenant.organizationId)).get(a.storageKey);
    if (!file) throw Errors.notFound('Asset file');
    return file;
  }

  async archiveAsset(req: Request, actor: AiActor, assetId: string) {
    if (!has(actor.tenant, P.CONTENT_ASSETS_MANAGE)) throw Errors.forbidden('You cannot manage creative assets');
    const current = await ContentAssetModel.findOne({ _id: new Types.ObjectId(assetId), organizationId: actor.tenant.organizationId, archivedAt: null }, { contentId: 1 }).lean<ContentAsset>();
    await this.assertAssetContentOpen(actor.tenant.organizationId, current?.contentId);
    const r = await ContentAssetModel.updateOne({ _id: new Types.ObjectId(assetId), organizationId: actor.tenant.organizationId, archivedAt: null }, { $set: { archivedAt: new Date() } });
    if (!r.matchedCount) throw Errors.notFound('Asset');
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.CONTENT_ASSET, resourceType: 'ContentAsset', resourceId: assetId, metadata: { archived: true } });
  }

  // ── Settings ───────────────────────────────────────────────────────────

  async settingsDto(organizationId: Types.ObjectId): Promise<ContentSettingsDto> {
    const s = await this.context.settings(organizationId);
    return { brandVoice: s?.brandVoice ?? null, messagingRules: s?.messagingRules ?? [], bannedPhrases: s?.bannedPhrases ?? [], requiredDisclaimer: s?.requiredDisclaimer ?? null, defaultLanguage: s?.defaultLanguage ?? 'en', defaultCta: s?.defaultCta ?? null, alwaysHashtags: s?.alwaysHashtags ?? [], cadence: s?.cadence ?? {}, timezone: s?.timezone ?? 'UTC', brandColors: s?.brandColors ?? [], typography: s?.typography ?? null, imageStyle: s?.imageStyle ?? null, version: s?.version ?? 0, updatedAt: iso(s?.updatedAt) };
  }

  async updateSettings(req: Request, actor: AiActor, input: ContentSettingsInput) {
    const org = actor.tenant.organizationId;
    const { version, ...fields } = input;
    const set = { brandVoice: fields.brandVoice ?? null, messagingRules: fields.messagingRules, bannedPhrases: fields.bannedPhrases, requiredDisclaimer: fields.requiredDisclaimer ?? null, defaultLanguage: fields.defaultLanguage, defaultCta: fields.defaultCta ?? null, alwaysHashtags: fields.alwaysHashtags.map((h) => `#${h.replace(/^#/, '')}`), cadence: fields.cadence, timezone: fields.timezone, brandColors: fields.brandColors, typography: fields.typography ?? null, imageStyle: fields.imageStyle ?? null, updatedBy: actor.userId };
    const existing = await ContentSettingsModel.findOne({ organizationId: org }, { version: 1 }).lean();
    if (!existing) {
      if (version !== 0) throw Errors.conflict('The settings changed. Reload and try again.');
      try {
        await ContentSettingsModel.create([{ organizationId: org, ...set, version: 1 }]);
      } catch (error) {
        if ((error as { code?: number }).code === 11000) throw Errors.conflict('The settings changed. Reload and try again.');
        throw error;
      }
    } else {
      const r = await ContentSettingsModel.updateOne({ organizationId: org, version }, { $set: set, $inc: { version: 1 } });
      if (!r.matchedCount) throw Errors.conflict('The settings changed. Reload and try again.');
    }
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.CONTENT_SETTINGS_UPDATE, resourceType: 'ContentSettings', metadata: { changed: Object.keys(fields) } });
    return this.settingsDto(org);
  }

  // ── Suggestions, overview, performance ─────────────────────────────────

  async suggestions(actor: AiActor): Promise<ContentSuggestionsDto> {
    const org = actor.tenant.organizationId;
    const ai = has(actor.tenant, P.AI_READ);
    const access = documentAccess(actor.viewer);
    const [settings, items, strategies, research, segments, campaigns] = await Promise.all([
      this.context.settings(org),
      ai ? BrainItemModel.find({ organizationId: org, archivedAt: null, verification: { $ne: 'REJECTED' }, kind: { $in: ['PRODUCT', 'PERSONA', 'SEGMENT', 'OBJECTIVE'] } }).sort({ updatedAt: -1 }).limit(60).lean() : [],
      ai ? StrategyModel.find({ organizationId: org, status: { $in: ['ACCEPTED', 'PENDING_REVIEW', 'DRAFT'] }, ...access }, { title: 1, status: 1, content: 1 }).sort({ updatedAt: -1 }).limit(10).lean() : [],
      ai ? ResearchReportModel.find({ organizationId: org, status: { $ne: 'ARCHIVED' }, ...access }, { topic: 1, mode: 1, findings: 1 }).sort({ createdAt: -1 }).limit(10).lean() : [],
      has(actor.tenant, P.AUDIENCES_READ) ? AudienceSegmentModel.find({ organizationId: org, archivedAt: null }, { name: 1, description: 1 }).limit(30).lean() : [],
      has(actor.tenant, P.CAMPAIGNS_READ) ? CampaignModel.find({ organizationId: org, status: { $in: ['ACTIVE', 'PAUSED'] } }, { name: 1, provider: 1 }).sort({ updatedAt: -1 }).limit(50).lean() : [],
    ]);
    const brainProfile = ai ? await BrainProfileModel.findOne({ organizationId: org }).lean() : null;
    const fields = (brainProfile?.fields ?? {}) as Record<string, { value?: string } | undefined>;
    const accepted = strategies.find((s) => s.status === 'ACCEPTED');
    const opportunities: ContentSuggestionDto[] = [];
    for (const t of ((accepted?.content as { campaignThemes?: Array<{ theme: string; description: string }> } | undefined)?.campaignThemes ?? []).slice(0, 3)) opportunities.push({ id: `strategy:${t.theme}`, title: `Content for the theme “${t.theme}”`, reason: `Theme in the accepted strategy “${accepted!.title}”.`, kind: 'STRATEGY', platform: null, format: null, purpose: 'THOUGHT_LEADERSHIP', topic: `${t.theme}: ${t.description}`.slice(0, 300), ref: `/intelligence/strategy/${accepted!._id}` });
    for (const r of research.filter((x) => x.mode === 'LIVE_SEARCH').slice(0, 2)) opportunities.push({ id: `research:${r._id}`, title: `Blog article on “${r.topic}”`, reason: 'Saved live research with sources can support a sourced article.', kind: 'RESEARCH', platform: 'BLOG', format: 'BLOG_ARTICLE', purpose: 'EDUCATIONAL', topic: r.topic, ref: `/intelligence/research/${r._id}` });
    for (const p of items.filter((i) => i.kind === 'PRODUCT').slice(0, 2)) opportunities.push({ id: `product:${p._id}`, title: `Carousel explaining ${p.title}`, reason: 'Product in the Marketing Brain without approved content yet.', kind: 'BRAIN', platform: 'INSTAGRAM', format: 'CAROUSEL', purpose: 'EDUCATIONAL', topic: p.title, ref: '/intelligence/brain' });
    const covered = await ContentItemModel.distinct('title', { organizationId: org, archivedAt: null, status: { $in: ['APPROVED', 'SCHEDULED', 'PUBLISHED'] } });
    return {
      products: items.filter((i) => i.kind === 'PRODUCT').map((i) => ({ id: String(i._id), title: i.title, verified: i.verification === 'VERIFIED' })),
      audiences: [
        ...segments.map((s) => ({ id: String(s._id), label: s.name, detail: s.description ?? null, source: 'SEGMENT' as const })),
        ...items.filter((i) => i.kind === 'PERSONA' || i.kind === 'SEGMENT').map((i) => ({ id: `brain:${i._id}`, label: i.title, detail: i.description ?? null, source: 'PERSONA' as const })),
        ...(accepted ? [{ id: `strategy:${accepted._id}`, label: 'Strategy target audience', detail: ((accepted.content ?? {}) as { targetAudience?: string }).targetAudience ?? null, source: 'STRATEGY' as const }] : []),
      ],
      strategies: strategies.map((s) => ({ id: String(s._id), title: `${s.title}${s.status === 'ACCEPTED' ? '' : ` (${s.status.toLowerCase().replace('_', ' ')})`}` })),
      research: research.map((r) => ({ id: String(r._id), topic: r.topic, mode: r.mode })),
      campaigns: campaigns.map((c) => ({ id: String(c._id), name: c.name, provider: c.provider })),
      defaults: { brandVoice: settings?.brandVoice ?? fields.brandVoice?.value ?? null, cta: settings?.defaultCta ?? null, language: settings?.defaultLanguage ?? 'en', objective: items.find((i) => i.kind === 'OBJECTIVE')?.title ?? null },
      opportunities: opportunities.filter((o) => !covered.some((t) => t.toLowerCase().includes(o.topic.toLowerCase().slice(0, 20)))).slice(0, 6),
    };
  }

  async overview(actor: AiActor): Promise<ContentOverviewDto> {
    const org = actor.tenant.organizationId;
    const today = todayIn(actor.tenant.organization.timezone || 'UTC');
    const since = new Date(Date.now() - 30 * 86_400_000);
    const [byStatus, byPlatform, byFormat, upcoming, recent, runs, availability, generator, suggestions, pending, briefCounts] = await Promise.all([
      ContentItemModel.aggregate<{ _id: ContentStatus; n: number }>([{ $match: { organizationId: org } }, { $group: { _id: '$status', n: { $sum: 1 } } }]),
      ContentItemModel.aggregate<{ _id: ContentPlatform; n: number }>([{ $match: { organizationId: org, archivedAt: null } }, { $group: { _id: '$platform', n: { $sum: 1 } } }]),
      ContentItemModel.aggregate<{ _id: ContentFormat; n: number }>([{ $match: { organizationId: org, archivedAt: null } }, { $group: { _id: '$format', n: { $sum: 1 } } }]),
      ContentCalendarEntryModel.find({ organizationId: org, date: { $gte: today, $lte: addDays(today, 14) } }).sort({ date: 1, time: 1 }).limit(10).lean<ContentCalendarEntry[]>(),
      ContentItemModel.find({ organizationId: org, archivedAt: null }, { body: 0, inputs: 0 }).sort({ updatedAt: -1 }).limit(8).lean<ContentItem[]>(),
      ContentGenerationRunModel.aggregate<{ _id: string; generations: number; failed: number }>([{ $match: { organizationId: org, createdAt: { $gte: since } } }, { $group: { _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt' } }, generations: { $sum: 1 }, failed: { $sum: { $cond: [{ $eq: ['$status', 'FAILED'] }, 1, 0] } } } }, { $sort: { _id: 1 } }]),
      this.context.build(actor, { type: 'SOCIAL', platform: 'INSTAGRAM', format: 'FEED_POST', topic: '' }).then((c) => c.availability),
      this.ai.orchestrator.availability(org, 'content', 'CONTENT_GENERATE'),
      this.suggestions(actor),
      ContentItemModel.find({ organizationId: org, archivedAt: null, status: 'PENDING_REVIEW' }, { body: 0, inputs: 0 }).sort({ updatedAt: -1 }).limit(8).lean<ContentItem[]>(),
      ContentBriefModel.aggregate<{ _id: string; n: number }>([{ $match: { organizationId: org, archivedAt: null } }, { $group: { _id: '$status', n: { $sum: 1 } } }]),
    ]);
    const testMode = Boolean(this.ctx.ai.providers.test);
    const all = byStatus.filter((s) => s._id !== 'ARCHIVED').reduce((n, s) => n + s.n, 0);
    return {
      totals: { all, byStatus: Object.fromEntries(CONTENT_STATUSES.map((s) => [s, byStatus.find((x) => x._id === s)?.n ?? 0])), byPlatform: Object.fromEntries(byPlatform.map((x) => [x._id, x.n])), byFormat: Object.fromEntries(byFormat.map((x) => [x._id, x.n])) },
      upcoming: await this.entryDtos(actor, upcoming),
      recent: await this.listDtos(actor, recent),
      pendingReview: await this.listDtos(actor, pending),
      briefs: { draft: briefCounts.find((b) => b._id === 'DRAFT')?.n ?? 0, ready: briefCounts.find((b) => b._id === 'READY')?.n ?? 0 },
      activity: runs.map((r) => ({ day: r._id, generations: r.generations, failed: r.failed })),
      intelligence: availability,
      opportunities: suggestions.opportunities,
      generator: { available: generator.ok, reason: generator.reason, testMode },
      publishing: { supported: false, reason: 'No social or blog publishing integration is connected. Approved and scheduled content stays in the internal calendar; nothing is posted automatically.' },
    };
  }

  async performance(actor: AiActor): Promise<ContentPerformanceDto> {
    const org = actor.tenant.organizationId;
    const linked = await ContentItemModel.find({ organizationId: org, archivedAt: null, campaignId: { $ne: null } }, { title: 1, campaignId: 1 }).limit(50).lean();
    const out: ContentPerformanceDto['linkedCampaigns'] = [];
    if (linked.length && has(actor.tenant, P.CAMPAIGNS_READ)) {
      const today = todayIn(actor.tenant.organization.timezone || 'UTC');
      const range = { from: addDays(today, -30), to: addDays(today, -1) };
      const analytics = new AnalyticsService(this.ctx);
      const q = campaignsQuerySchema.parse({ preset: 'custom', from: range.from, to: range.to, compare: 'false' });
      const { page: _p, limit: _l, sort: _s, order: _o, ...rest } = q;
      const rows = await analytics.allCampaignRows(actor.tenant, rest, analytics.resolveRange(actor.tenant, q));
      for (const l of linked) {
        const r = rows.find((x) => x.id === String(l.campaignId));
        if (r) out.push({ content: { id: String(l._id), title: l.title }, campaign: { id: r.id, name: r.name, provider: r.provider }, currency: r.currency, spendMicros: r.totals.spendMicros, clicks: r.totals.clicks, platformLeads: r.totals.leads, ctr: r.derived.ctr, range });
      }
    }
    return {
      supported: false,
      reason: 'Content-level performance needs an organic publishing or insights integration (e.g. Instagram, Facebook or LinkedIn page insights). None is connected, so no content-level reach, engagement or conversions are shown.',
      dataSources: [
        { name: 'Instagram / Facebook organic insights', status: 'NOT_INTEGRATED', detail: 'Requires a Meta Page/Instagram insights integration with the necessary permissions.' },
        { name: 'LinkedIn page analytics', status: 'NOT_INTEGRATED', detail: 'Requires a LinkedIn Marketing API integration.' },
        { name: 'X analytics', status: 'NOT_INTEGRATED', detail: 'Requires an X API integration.' },
        { name: 'Blog / website analytics', status: 'NOT_INTEGRATED', detail: 'Requires a web analytics integration.' },
        { name: 'Paid campaign metrics (Google Ads, Meta Ads)', status: 'AVAILABLE', detail: 'Campaign-level, platform-reported. Shown below only for content linked to a campaign; they are not attributed to the content.' },
      ],
      linkedCampaigns: out,
      notes: ['Campaign metrics are campaign-level and platform-reported; they do not measure an individual content item and do not show that the content caused any result.'],
    };
  }
}
