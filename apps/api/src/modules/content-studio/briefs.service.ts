import type { Request } from 'express';
import { Types } from 'mongoose';
import { AUDIT_ACTIONS, CONTENT_LIMITS, CONTENT_TONE_LABELS, PERMISSIONS, PLATFORM_RULES, type ContentFormat, type ContentPlatform, type ContentPurpose } from '@mp/shared';
import type { ContentBriefDto, ContentBriefListItemDto, ContentCollectionDto, StrategyContentDto } from '@mp/types';
import { blogGenerateSchema, socialGenerateSchema, type ContentBriefCreateInput, type ContentBriefListQuery, type ContentBriefUpdateInput } from '@mp/validators';
import type { AppContext } from '../../app-context';
import { Errors } from '../../lib/errors';
import { BrainItemModel } from '../ai/models/brain.models';
import { StrategyModel } from '../ai/models/documents.models';
import { documentAccess, has, type AiActor } from '../ai/runtime/tenant';
import { CampaignModel } from '../integrations/models/ad-entities.model';
import { AudienceSegmentModel } from '../optimization/models';
import { UserModel } from '../users/user.model';
import type { ContentStudioService } from './content.service';
import { toStoredSources } from './context';
import { ContentBriefModel, ContentCollectionModel, ContentItemModel, type ContentBrief, type ContentCollection } from './models';

const P = PERMISSIONS;
const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const iso = (d: Date | null | undefined) => (d ? new Date(d).toISOString() : null);
const oid = (v: string | null | undefined) => (v ? new Types.ObjectId(v) : null);
/** Fields that change which intelligence is relevant: editing them re-collects the evidence. */
const EVIDENCE_FIELDS = ['topic', 'objective', 'keywords', 'platform', 'format', 'audienceSegmentId', 'campaignId', 'strategyId', 'productItemId', 'researchIds'] as const;

/**
 * Content briefs and collections (M12). A brief is the planning record content is generated or
 * drafted from; its evidence is collected deterministically from the shared intelligence context,
 * so briefs work while AI providers are paused. Content created from a brief keeps the brief's
 * objective, audience, strategy and evidence.
 */
export class ContentBriefService {
  constructor(private readonly ctx: AppContext, private readonly studio: ContentStudioService) {}

  // ── Helpers ────────────────────────────────────────────────────────────

  private isOwner(actor: AiActor, b: Pick<ContentBrief, 'ownerId'>) {
    return Boolean(actor.userId && b.ownerId.equals(actor.userId));
  }
  private canEdit(actor: AiActor, b: ContentBrief) {
    return !b.archivedAt && has(actor.tenant, P.CONTENT_UPDATE) && (this.isOwner(actor, b) || has(actor.tenant, P.CONTENT_MANAGE));
  }

  private async find(actor: AiActor, id: string): Promise<ContentBrief> {
    if (!Types.ObjectId.isValid(id)) throw Errors.notFound('Brief');
    const b = await ContentBriefModel.findOne({ _id: new Types.ObjectId(id), organizationId: actor.tenant.organizationId }).lean<ContentBrief>();
    if (!b) throw Errors.notFound('Brief');
    return b;
  }

  /** Collects the evidence snapshot for a brief from the shared intelligence context (no AI). */
  private async evidence(actor: AiActor, b: Pick<ContentBrief, 'title' | 'objective' | 'topic' | 'keywords' | 'platform' | 'format' | 'audience' | 'keyMessages' | 'cta' | 'notes' | 'audienceSegmentId' | 'campaignId' | 'strategyId' | 'productItemId' | 'researchIds'>) {
    const built = await this.studio.context.build(actor, {
      type: b.platform === 'BLOG' ? 'BLOG' : 'SOCIAL',
      platform: b.platform,
      format: b.format,
      topic: b.topic ?? b.objective,
      keywords: b.keywords,
      audienceSegmentId: b.audienceSegmentId ? String(b.audienceSegmentId) : undefined,
      productItemId: b.productItemId ? String(b.productItemId) : undefined,
      campaignId: b.campaignId ? String(b.campaignId) : undefined,
      strategyId: b.strategyId ? String(b.strategyId) : undefined,
      researchIds: b.researchIds.map(String),
    });
    // The brief itself is not evidence for the brief.
    const items = built.items.filter((i) => i.kind !== 'BRIEF' && i.kind !== 'REFERENCE').slice(0, CONTENT_LIMITS.maxBriefEvidence);
    return { evidence: toStoredSources(items), evidenceAvailability: built.availability.filter((a) => a.kind !== 'BRIEF' && a.kind !== 'REFERENCE'), evidenceCollectedAt: built.builtAt, contextVersion: built.contextVersion, outdated: null };
  }

  private async refs(actor: AiActor, briefs: ContentBrief[]) {
    const org = actor.tenant.organizationId;
    const ids = (pick: (b: ContentBrief) => Types.ObjectId | null) => [...new Set(briefs.map(pick).filter(Boolean).map(String))].map((s) => new Types.ObjectId(s));
    const [users, strategies, segments, campaigns, products, counts] = await Promise.all([
      UserModel.find({ _id: { $in: ids((b) => b.ownerId) } }, { name: 1 }).lean(),
      ids((b) => b.strategyId).length && has(actor.tenant, P.AI_READ) ? StrategyModel.find({ organizationId: org, _id: { $in: ids((b) => b.strategyId) }, ...documentAccess(actor.viewer) }, { title: 1 }).lean() : [],
      ids((b) => b.audienceSegmentId).length && has(actor.tenant, P.AUDIENCES_READ) ? AudienceSegmentModel.find({ organizationId: org, _id: { $in: ids((b) => b.audienceSegmentId) } }, { name: 1 }).lean() : [],
      ids((b) => b.campaignId).length && has(actor.tenant, P.CAMPAIGNS_READ) ? CampaignModel.find({ organizationId: org, _id: { $in: ids((b) => b.campaignId) } }, { name: 1 }).lean() : [],
      ids((b) => b.productItemId).length && has(actor.tenant, P.AI_READ) ? BrainItemModel.find({ organizationId: org, _id: { $in: ids((b) => b.productItemId) } }, { title: 1 }).lean() : [],
      ContentItemModel.aggregate<{ _id: Types.ObjectId; n: number }>([{ $match: { organizationId: org, briefId: { $in: briefs.map((b) => b._id) } } }, { $group: { _id: '$briefId', n: { $sum: 1 } } }]),
    ]);
    const by = <T extends { _id: Types.ObjectId }>(rows: T[], id: Types.ObjectId | null) => (id ? rows.find((r) => r._id.equals(id)) : undefined);
    return {
      owner: (id: Types.ObjectId) => ({ id: String(id), name: by(users, id)?.name ?? 'Former member' }),
      strategy: (id: Types.ObjectId | null) => (id ? { id: String(id), title: by(strategies, id)?.title ?? 'Strategy (restricted)' } : null),
      segment: (id: Types.ObjectId | null) => (id ? { id: String(id), name: by(segments, id)?.name ?? 'Audience segment' } : null),
      campaign: (id: Types.ObjectId | null) => (id ? { id: String(id), name: by(campaigns, id)?.name ?? 'Campaign' } : null),
      product: (id: Types.ObjectId | null) => (id ? { id: String(id), title: by(products, id)?.title ?? 'Marketing Brain item' } : null),
      count: (id: Types.ObjectId) => counts.find((c) => c._id.equals(id))?.n ?? 0,
    };
  }

  async dto(actor: AiActor, b: ContentBrief): Promise<ContentBriefDto> {
    const r = await this.refs(actor, [b]);
    const generate = !b.archivedAt && has(actor.tenant, P.CONTENT_CREATE) && has(actor.tenant, P.CONTENT_GENERATE) && has(actor.tenant, P.AI_USE);
    return {
      id: String(b._id),
      title: b.title,
      status: b.status,
      objective: b.objective,
      purpose: b.purpose,
      platform: b.platform,
      format: b.format,
      topic: b.topic,
      audience: b.audience,
      audienceSegment: r.segment(b.audienceSegmentId),
      campaign: r.campaign(b.campaignId),
      strategy: r.strategy(b.strategyId),
      productItem: r.product(b.productItemId),
      researchIds: b.researchIds.map(String),
      keyMessages: b.keyMessages,
      tone: b.tone,
      toneNotes: b.toneNotes,
      cta: b.cta,
      language: b.language,
      keywords: b.keywords,
      searchIntent: b.searchIntent,
      wordCount: b.wordCount,
      length: b.length,
      notes: b.notes,
      evidence: b.evidence.map((e) => ({ ...e, asOf: iso(e.asOf) })),
      evidenceAvailability: b.evidenceAvailability,
      evidenceCollectedAt: iso(b.evidenceCollectedAt),
      contextVersion: b.contextVersion,
      contentCount: r.count(b._id),
      outdated: b.outdated ? { since: b.outdated.since.toISOString(), reasons: b.outdated.reasons.map((x) => ({ type: x.type, summary: x.summary, at: x.at.toISOString() })) } : null,
      owner: r.owner(b.ownerId),
      version: b.version,
      archivedAt: iso(b.archivedAt),
      createdAt: b.createdAt.toISOString(),
      updatedAt: b.updatedAt.toISOString(),
      allowed: { edit: this.canEdit(actor, b), generate, draft: !b.archivedAt && has(actor.tenant, P.CONTENT_CREATE), archive: has(actor.tenant, P.CONTENT_DELETE) && (this.isOwner(actor, b) || has(actor.tenant, P.CONTENT_MANAGE)) },
    };
  }

  // ── Briefs ─────────────────────────────────────────────────────────────

  async list(actor: AiActor, q: ContentBriefListQuery & { archived?: boolean }) {
    const filter: Record<string, unknown> = { organizationId: actor.tenant.organizationId, archivedAt: q.status === 'ARCHIVED' ? { $ne: null } : null };
    if (q.status && q.status !== 'ARCHIVED') filter.status = q.status;
    if (q.platform) filter.platform = q.platform;
    if (q.strategyId) filter.strategyId = new Types.ObjectId(q.strategyId);
    if (q.campaignId) filter.campaignId = new Types.ObjectId(q.campaignId);
    if (q.q) filter.searchText = { $regex: escapeRegex(q.q.toLowerCase()) };
    const [rows, total] = await Promise.all([ContentBriefModel.find(filter).sort({ updatedAt: -1 }).skip((q.page - 1) * q.limit).limit(q.limit).lean<ContentBrief[]>(), ContentBriefModel.countDocuments(filter)]);
    const r = await this.refs(actor, rows);
    const items: ContentBriefListItemDto[] = rows.map((b) => ({ id: String(b._id), title: b.title, status: b.archivedAt ? 'ARCHIVED' : b.status, objective: b.objective, platform: b.platform, format: b.format, strategy: r.strategy(b.strategyId), evidenceCount: b.evidence.length, contentCount: r.count(b._id), owner: r.owner(b.ownerId), updatedAt: b.updatedAt.toISOString() }));
    return { items, total, page: q.page, limit: q.limit };
  }

  async get(actor: AiActor, id: string) {
    return this.dto(actor, await this.find(actor, id));
  }

  async create(req: Request, actor: AiActor, input: ContentBriefCreateInput) {
    if (!has(actor.tenant, P.CONTENT_CREATE)) throw Errors.forbidden('You cannot create briefs');
    await this.studio.assertRefs(actor, input);
    const base = {
      title: input.title,
      objective: input.objective,
      purpose: input.purpose,
      platform: input.platform,
      format: input.format,
      topic: input.topic ?? null,
      audience: input.audience ?? null,
      audienceSegmentId: oid(input.audienceSegmentId),
      campaignId: oid(input.campaignId),
      strategyId: oid(input.strategyId),
      productItemId: oid(input.productItemId),
      researchIds: input.researchIds.map((r) => new Types.ObjectId(r)),
      keyMessages: input.keyMessages,
      tone: input.tone ?? null,
      toneNotes: input.toneNotes ?? null,
      cta: input.cta ?? null,
      language: input.language,
      keywords: input.keywords,
      searchIntent: input.searchIntent ?? null,
      wordCount: input.wordCount ?? null,
      length: input.length ?? null,
      notes: input.notes ?? null,
    };
    const evidence = await this.evidence(actor, base);
    const [doc] = await ContentBriefModel.create([{ organizationId: actor.tenant.organizationId, ...base, ...evidence, searchText: `${input.title} ${input.objective} ${input.topic ?? ''}`.toLowerCase(), ownerId: actor.userId!, createdBy: actor.userId!, status: 'DRAFT' }]);
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.CONTENT_BRIEF_CREATE, resourceType: 'ContentBrief', resourceId: doc!._id, metadata: { platform: input.platform, format: input.format, evidence: evidence.evidence.length } });
    return this.dto(actor, doc!.toObject());
  }

  async update(req: Request, actor: AiActor, id: string, input: ContentBriefUpdateInput) {
    const b = await this.find(actor, id);
    if (!this.canEdit(actor, b)) throw b.archivedAt ? Errors.conflict('Restore the brief before editing it.') : Errors.forbidden('You can edit only your own briefs');
    await this.studio.assertRefs(actor, { campaignId: input.campaignId, audienceSegmentId: input.audienceSegmentId, productItemId: input.productItemId, strategyId: input.strategyId, researchIds: input.researchIds });
    const platform = input.platform ?? b.platform;
    const format = input.format ?? b.format;
    if (input.platform || input.format) {
      if (!PLATFORM_RULES[platform].formats.includes(format)) throw Errors.badRequest('This format is not supported on this platform');
    }
    const { version, ...fields } = input;
    const set: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(fields)) {
      if (v === undefined) continue;
      set[k] = ['audienceSegmentId', 'campaignId', 'strategyId', 'productItemId'].includes(k) ? oid(v as string | null) : k === 'researchIds' ? (v as string[]).map((r) => new Types.ObjectId(r)) : v;
    }
    const next = { ...b, ...set } as ContentBrief;
    set.searchText = `${next.title} ${next.objective} ${next.topic ?? ''}`.toLowerCase();
    if (EVIDENCE_FIELDS.some((f) => f in fields && fields[f] !== undefined)) Object.assign(set, await this.evidence(actor, next));
    const updated = await ContentBriefModel.findOneAndUpdate({ _id: b._id, organizationId: b.organizationId, version }, { $set: set, $inc: { version: 1 } }, { returnDocument: 'after' }).lean<ContentBrief>();
    if (!updated) throw Errors.conflict('The brief was changed elsewhere. Reload to continue.');
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.CONTENT_BRIEF_UPDATE, resourceType: 'ContentBrief', resourceId: b._id, metadata: { fields: Object.keys(fields).filter((k) => fields[k as keyof typeof fields] !== undefined) } });
    return this.dto(actor, updated);
  }

  async refreshEvidence(req: Request, actor: AiActor, id: string, version: number) {
    const b = await this.find(actor, id);
    if (!this.canEdit(actor, b)) throw Errors.forbidden('You can edit only your own briefs');
    const updated = await ContentBriefModel.findOneAndUpdate({ _id: b._id, organizationId: b.organizationId, version }, { $set: await this.evidence(actor, b), $inc: { version: 1 } }, { returnDocument: 'after' }).lean<ContentBrief>();
    if (!updated) throw Errors.conflict('The brief was changed elsewhere. Reload to continue.');
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.CONTENT_BRIEF_UPDATE, resourceType: 'ContentBrief', resourceId: b._id, metadata: { evidenceRefreshed: true, evidence: updated.evidence.length } });
    return this.dto(actor, updated);
  }

  async setArchived(req: Request, actor: AiActor, id: string, archived: boolean) {
    const b = await this.find(actor, id);
    if (!has(actor.tenant, P.CONTENT_DELETE) || (!this.isOwner(actor, b) && !has(actor.tenant, P.CONTENT_MANAGE))) throw Errors.forbidden('You cannot archive this brief');
    const updated = await ContentBriefModel.findOneAndUpdate({ _id: b._id, organizationId: b.organizationId, archivedAt: archived ? null : { $ne: null } }, { $set: { archivedAt: archived ? new Date() : null }, $inc: { version: 1 } }, { returnDocument: 'after' }).lean<ContentBrief>();
    if (!updated) throw Errors.conflict(archived ? 'Already archived.' : 'The brief is not archived.');
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.CONTENT_BRIEF_ARCHIVE, resourceType: 'ContentBrief', resourceId: b._id, metadata: { archived } });
    return this.dto(actor, updated);
  }

  /** Generates content from a brief through the content agent (409 when no provider is available). */
  async generate(req: Request, actor: AiActor, id: string, clientRequestId: string | undefined) {
    const b = await this.find(actor, id);
    if (b.archivedAt) throw Errors.conflict('Restore the brief before generating content from it.');
    const tone = [b.tone ? CONTENT_TONE_LABELS[b.tone] : null, b.toneNotes].filter(Boolean).join(' — ') || undefined;
    const common = {
      purpose: b.purpose,
      topic: (b.topic ?? b.objective).slice(0, 300),
      objective: b.objective.slice(0, 300),
      audience: b.audience?.slice(0, 300) ?? undefined,
      tone,
      language: b.language,
      cta: b.cta ?? undefined,
      title: b.title,
      audienceSegmentId: b.audienceSegmentId ? String(b.audienceSegmentId) : undefined,
      productItemId: b.productItemId ? String(b.productItemId) : undefined,
      campaignId: b.campaignId ? String(b.campaignId) : undefined,
      strategyId: b.strategyId ? String(b.strategyId) : undefined,
      researchIds: b.researchIds.length ? b.researchIds.map(String) : undefined,
      clientRequestId,
    };
    const briefRef = { id: b._id, title: b.title, objective: b.objective, audience: b.audience, keyMessages: b.keyMessages, cta: b.cta, tone: tone ?? null, notes: b.notes, evidence: b.evidence };
    const strip = <T extends Record<string, unknown>>(o: T) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;
    if (b.platform === 'BLOG') {
      if (!b.keywords.length) throw Errors.badRequest('Add at least one keyword to the brief — the first is used as the primary keyword.');
      const parsed = blogGenerateSchema.safeParse(strip({ ...common, primaryKeyword: b.keywords[0], secondaryKeywords: b.keywords.slice(1), searchIntent: b.searchIntent ?? undefined, wordCount: b.wordCount ?? undefined }));
      if (!parsed.success) throw Errors.badRequest(`The brief is incomplete for a blog article: ${parsed.error.issues[0]?.message ?? 'invalid'}`);
      return this.studio.generate(req, actor, 'BLOG', { ...parsed.data, brief: briefRef });
    }
    const parsed = socialGenerateSchema.safeParse(strip({ ...common, platform: b.platform, format: b.format, length: b.length ?? undefined }));
    if (!parsed.success) throw Errors.badRequest(`The brief is incomplete: ${parsed.error.issues[0]?.message ?? 'invalid'}`);
    return this.studio.generate(req, actor, 'SOCIAL', { ...parsed.data, brief: briefRef });
  }

  /** Creates an empty manual draft carrying the brief's lineage and evidence (no AI). */
  async draft(req: Request, actor: AiActor, id: string, title: string | undefined) {
    if (!has(actor.tenant, P.CONTENT_CREATE)) throw Errors.forbidden('You cannot create content');
    const b = await this.find(actor, id);
    if (b.archivedAt) throw Errors.conflict('Restore the brief before drafting content from it.');
    return this.studio.createManual(req, actor, {
      type: b.platform === 'BLOG' ? 'BLOG' : 'SOCIAL',
      platform: b.platform,
      format: b.format,
      purpose: b.purpose,
      title: title ?? b.title,
      tags: [],
      language: b.language,
      ...(b.campaignId && { campaignId: String(b.campaignId) }),
      objective: b.objective,
      ...(b.audience && { audience: b.audience }),
      ...(b.strategyId && { strategyId: String(b.strategyId) }),
      ...(b.audienceSegmentId && { audienceSegmentId: String(b.audienceSegmentId) }),
      briefId: b._id,
      evidence: b.evidence,
    });
  }

  // ── Content plan from an approved strategy ─────────────────────────────

  /**
   * Turns an accepted strategy into draft briefs (deterministic — no AI): content pillars and their
   * topics, video and social recommendations, and SEO focus topics. Each brief links the strategy,
   * keeps the pillar's audience and rationale, and collects its own evidence. Re-running skips
   * briefs that already exist for the same strategy and title.
   */
  async planFromStrategy(req: Request, actor: AiActor, strategyId: string) {
    if (!has(actor.tenant, P.CONTENT_CREATE)) throw Errors.forbidden('You cannot create briefs');
    const org = actor.tenant.organizationId;
    const strategy = await StrategyModel.findOne({ organizationId: org, _id: new Types.ObjectId(strategyId), ...documentAccess(actor.viewer) }).lean();
    if (!strategy) throw Errors.notFound('Strategy');
    if (strategy.status !== 'ACCEPTED') throw Errors.conflict('Only an accepted strategy can be turned into a content plan.');
    const c = (strategy.content ?? {}) as unknown as Partial<StrategyContentDto>;
    const objective = (c.businessObjective || c.executiveSummary || strategy.title).slice(0, 500);
    type Plan = { title: string; platform: ContentPlatform; format: ContentFormat; purpose: ContentPurpose; audience: string | null; keyMessages: string[]; notes: string; keywords: string[] };
    const plans: Plan[] = [];
    const formatFor = (hint: string): { platform: ContentPlatform; format: ContentFormat } => {
      const h = hint.toLowerCase();
      if (/blog|article|seo/.test(h)) return { platform: 'BLOG', format: 'BLOG_ARTICLE' };
      if (/reel|video|short/.test(h)) return { platform: 'INSTAGRAM', format: 'REEL_SCRIPT' };
      if (/carousel/.test(h)) return { platform: 'INSTAGRAM', format: 'CAROUSEL' };
      if (/story/.test(h)) return { platform: 'INSTAGRAM', format: 'STORY' };
      if (/linkedin/.test(h)) return { platform: 'LINKEDIN', format: 'TEXT_POST' };
      if (/facebook/.test(h)) return { platform: 'FACEBOOK', format: 'FEED_POST' };
      if (/\bx\b|twitter/.test(h)) return { platform: 'X', format: 'TEXT_POST' };
      return { platform: 'INSTAGRAM', format: 'FEED_POST' };
    };
    for (const p of c.contentPillars ?? []) {
      for (const [i, topic] of p.topics.slice(0, 2).entries()) {
        const f = formatFor(p.formats[i] ?? p.formats[0] ?? '');
        plans.push({ title: topic, ...f, purpose: 'EDUCATIONAL', audience: p.audience || null, keyMessages: [p.description.slice(0, 300)].filter(Boolean), notes: `Content pillar “${p.pillar}” from the strategy “${strategy.title}”.`, keywords: [] });
      }
    }
    for (const v of c.videoRecommendations ?? []) plans.push({ title: v.concept, platform: 'INSTAGRAM', format: 'REEL_SCRIPT', purpose: 'BRAND_AWARENESS', audience: c.targetAudience || null, keyMessages: [v.purpose.slice(0, 300)].filter(Boolean), notes: `Video recommendation (${v.format}) from the strategy “${strategy.title}”.`, keywords: [] });
    for (const s of c.socialRecommendations ?? []) plans.push({ title: s.idea, ...formatFor(`${s.platform} ${s.format}`), purpose: 'ENGAGEMENT', audience: c.targetAudience || null, keyMessages: [], notes: `Social recommendation from the strategy “${strategy.title}”.`, keywords: [] });
    for (const t of c.seoStrategy?.focusTopics ?? []) plans.push({ title: t, platform: 'BLOG', format: 'BLOG_ARTICLE', purpose: 'EDUCATIONAL', audience: c.targetAudience || null, keyMessages: [], notes: `SEO focus topic from the strategy “${strategy.title}”. Keyword themes: ${(c.seoStrategy?.keywordThemes ?? []).join(', ') || 'none stated'}.`, keywords: [t.slice(0, 100)] });
    if (!plans.length) for (const th of c.campaignThemes ?? []) plans.push({ title: th.theme, platform: 'INSTAGRAM', format: 'FEED_POST', purpose: 'BRAND_AWARENESS', audience: c.targetAudience || null, keyMessages: [th.description.slice(0, 300)].filter(Boolean), notes: `Campaign theme from the strategy “${strategy.title}”.`, keywords: [] });
    if (!plans.length) throw Errors.conflict('This strategy has no content pillars, recommendations or themes to plan from.');
    const created: ContentBriefDto[] = [];
    const skipped: string[] = [];
    for (const p of plans.slice(0, 12)) {
      const title = p.title.slice(0, 200);
      if (await ContentBriefModel.exists({ organizationId: org, strategyId: strategy._id, title, archivedAt: null })) {
        skipped.push(title);
        continue;
      }
      created.push(await this.create(req, actor, { title, objective, purpose: p.purpose, platform: p.platform, format: p.format, topic: title.slice(0, 300), ...(p.audience && { audience: p.audience.slice(0, 500) }), strategyId: String(strategy._id), researchIds: [], keyMessages: p.keyMessages, language: 'en', keywords: p.keywords, ...(p.platform === 'BLOG' && { wordCount: 1200 }), notes: p.notes.slice(0, 2000) }));
    }
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.CONTENT_PLAN, resourceType: 'Strategy', resourceId: strategy._id, metadata: { created: created.length, skipped: skipped.length } });
    return { created, skipped };
  }

  // ── Collections ────────────────────────────────────────────────────────

  private collectionDto(c: ContentCollection, count: number): ContentCollectionDto {
    return { id: String(c._id), name: c.name, description: c.description, itemCount: count, version: c.version, createdAt: c.createdAt.toISOString() };
  }

  async collections(actor: AiActor) {
    const org = actor.tenant.organizationId;
    const [rows, counts] = await Promise.all([
      ContentCollectionModel.find({ organizationId: org }).sort({ name: 1 }).limit(CONTENT_LIMITS.maxCollections).lean<ContentCollection[]>(),
      ContentItemModel.aggregate<{ _id: Types.ObjectId; n: number }>([{ $match: { organizationId: org, archivedAt: null } }, { $unwind: '$collectionIds' }, { $group: { _id: '$collectionIds', n: { $sum: 1 } } }]),
    ]);
    return rows.map((c) => this.collectionDto(c, counts.find((x) => x._id.equals(c._id))?.n ?? 0));
  }

  async createCollection(req: Request, actor: AiActor, input: { name: string; description?: string | undefined }) {
    if (!has(actor.tenant, P.CONTENT_UPDATE)) throw Errors.forbidden('You cannot manage collections');
    const org = actor.tenant.organizationId;
    if ((await ContentCollectionModel.countDocuments({ organizationId: org })) >= CONTENT_LIMITS.maxCollections) throw Errors.conflict(`At most ${CONTENT_LIMITS.maxCollections} collections.`);
    try {
      const [c] = await ContentCollectionModel.create([{ organizationId: org, name: input.name, description: input.description ?? null, createdBy: actor.userId! }]);
      await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.CONTENT_COLLECTION_UPDATE, resourceType: 'ContentCollection', resourceId: c!._id, metadata: { created: true } });
      return this.collectionDto(c!.toObject(), 0);
    } catch (error) {
      if ((error as { code?: number }).code === 11000) throw Errors.conflict('A collection with this name already exists.');
      throw error;
    }
  }

  async updateCollection(req: Request, actor: AiActor, id: string, input: { name?: string | undefined; description?: string | null | undefined; version: number }) {
    if (!has(actor.tenant, P.CONTENT_UPDATE)) throw Errors.forbidden('You cannot manage collections');
    const set = { ...(input.name && { name: input.name }), ...(input.description !== undefined && { description: input.description }) };
    try {
      const c = await ContentCollectionModel.findOneAndUpdate({ _id: new Types.ObjectId(id), organizationId: actor.tenant.organizationId, version: input.version }, { $set: set, $inc: { version: 1 } }, { returnDocument: 'after' }).lean<ContentCollection>();
      if (!c) {
        if (await ContentCollectionModel.exists({ _id: new Types.ObjectId(id), organizationId: actor.tenant.organizationId })) throw Errors.conflict('The collection changed. Reload and try again.');
        throw Errors.notFound('Collection');
      }
      await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.CONTENT_COLLECTION_UPDATE, resourceType: 'ContentCollection', resourceId: c._id, metadata: { fields: Object.keys(set) } });
      const n = await ContentItemModel.countDocuments({ organizationId: actor.tenant.organizationId, archivedAt: null, collectionIds: c._id });
      return this.collectionDto(c, n);
    } catch (error) {
      if ((error as { code?: number }).code === 11000) throw Errors.conflict('A collection with this name already exists.');
      throw error;
    }
  }

  /** Deletes a collection; its content stays (only the grouping is removed). */
  async deleteCollection(req: Request, actor: AiActor, id: string) {
    if (!has(actor.tenant, P.CONTENT_MANAGE)) throw Errors.forbidden('You cannot delete collections');
    const org = actor.tenant.organizationId;
    const r = await ContentCollectionModel.deleteOne({ _id: new Types.ObjectId(id), organizationId: org });
    if (!r.deletedCount) throw Errors.notFound('Collection');
    await ContentItemModel.updateMany({ organizationId: org, collectionIds: new Types.ObjectId(id) }, { $pull: { collectionIds: new Types.ObjectId(id) } });
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.CONTENT_COLLECTION_UPDATE, resourceType: 'ContentCollection', resourceId: id, metadata: { deleted: true } });
  }
}
