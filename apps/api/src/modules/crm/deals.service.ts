import type { Request } from 'express';
import { Types, type ClientSession } from 'mongoose';
import { AmountError, AUDIT_ACTIONS, PERMISSIONS, evaluateTransition, parseAmountToMinor, todayIn, weightedMinor, type StageDefinition } from '@mp/shared';
import type { BoardDto, DealDto, DealListItemDto, Paginated } from '@mp/types';
import type { CreateDealInput, DealsExportQuery, DealsQuery, DealTransitionInput, UpdateDealInput } from '@mp/validators';
import type { AppContext } from '../../app-context';
import { withTransaction } from '../../lib/database';
import { Errors } from '../../lib/errors';
import type { TenantContext } from '../../middleware/organization-context';
import { CampaignModel } from '../integrations/models/ad-entities.model';
import { LeadModel, type Lead } from '../leads/models/lead.model';
import { ownedAccess, ownerForCreate, withAccess, type CrmViewer } from './access';
import { CrmActivityService } from './activity.service';
import { leadLinks } from './contacts.service';
import { escapeRegex, money, moneyOf, paginated, toCsv, weighted } from './dto';
import { DealModel, type Deal, type StageChange } from './models/deal.model';
import { PipelineModel, type Pipeline, type PipelineStage } from './models/pipeline.model';
import { PipelineService } from './pipelines.service';
import { assertMembers, assertVisible, assertVisibleMany, RefResolver } from './references';

const toDefinition = (s: PipelineStage): StageDefinition => ({ id: String(s._id), name: s.name, category: s.category, probability: s.probability, order: s.order, archived: s.archived, requirements: s.requirements ?? {} });

function parseAmount(amount: string | null | undefined, currency: string, path = 'body.amount'): number | null {
  if (amount === null || amount === undefined) return null;
  try {
    return parseAmountToMinor(amount, currency);
  } catch (error) {
    if (error instanceof AmountError || error instanceof RangeError) throw Errors.validation([{ path, message: error.message }]);
    throw error;
  }
}

/**
 * Deals. Stage changes go exclusively through `transition`, which applies the shared rules
 * (`evaluateTransition`), appends history and is guarded by the deal version, so concurrent
 * changes cannot silently overwrite each other.
 */
export class DealService {
  readonly activity = new CrmActivityService();
  readonly pipelines: PipelineService;

  constructor(private readonly ctx: AppContext) {
    this.pipelines = new PipelineService(ctx);
  }

  private today(tenant: TenantContext) {
    return todayIn(tenant.organization.timezone || 'UTC');
  }

  async load(tenant: TenantContext, viewer: CrmViewer, id: string, session?: ClientSession) {
    const query = DealModel.findOne(withAccess({ _id: new Types.ObjectId(id), organizationId: tenant.organizationId }, ownedAccess(viewer)));
    const deal = await (session ? query.session(session) : query.lean<Deal>());
    if (!deal) throw Errors.notFound('Deal');
    return deal as Deal;
  }

  /** Pipeline + entry stage for a new deal (default pipeline, first open stage). */
  private async entryStage(tenant: TenantContext, viewer: CrmViewer, pipelineId?: string, stageId?: string, session?: ClientSession) {
    await this.pipelines.ensureDefault(tenant, viewer.oid);
    const pipeline = pipelineId ? (await this.pipelines.get(tenant, pipelineId, session)).toObject() : await this.pipelines.defaultPipeline(tenant);
    if (!pipeline) throw Errors.notFound('Pipeline');
    if (!pipeline.isActive) throw Errors.conflict('The pipeline is inactive');
    const ordered = [...pipeline.stages].sort((a, b) => a.order - b.order);
    const stage = stageId ? ordered.find((s) => String(s._id) === stageId) : ordered.find((s) => s.category === 'OPEN' && !s.archived);
    if (!stage) throw Errors.validation([{ path: 'body.stageId', message: 'The stage does not belong to the pipeline' }]);
    if (stage.archived || stage.category !== 'OPEN') throw Errors.validation([{ path: 'body.stageId', message: 'New deals start in an active open stage' }]);
    return { pipeline: pipeline as Pipeline, stage };
  }

  async create(req: Request, tenant: TenantContext, viewer: CrmViewer, body: CreateDealInput, options: { session?: ClientSession; sourceLeadId?: Types.ObjectId; audit?: boolean; trustedLinks?: boolean } = {}): Promise<Types.ObjectId> {
    const ownerId = ownerForCreate(viewer, body.ownerId);
    await assertMembers(tenant, [ownerId], 'body.ownerId');
    const linked = [...(body.contactIds ?? []), ...(body.primaryContactId ? [body.primaryContactId] : [])];
    if (body.companyId && !options.trustedLinks) await assertVisible(tenant, viewer, 'company', body.companyId, 'body.companyId');
    const contactIds = options.trustedLinks ? [...new Set(linked)].map((c) => new Types.ObjectId(c)) : await assertVisibleMany(tenant, viewer, 'contact', [...(body.contactIds ?? []), ...(body.primaryContactId ? [body.primaryContactId] : [])], 'body.contactIds');
    const leadIds = options.sourceLeadId ? [options.sourceLeadId] : await assertVisibleMany(tenant, viewer, 'lead', body.leadIds ?? [], 'body.leadIds');
    if (body.probability !== undefined && !tenant.permissions.includes(PERMISSIONS.DEALS_SET_PROBABILITY)) throw Errors.forbidden('Setting a deal probability requires the probability permission');
    const amountMinor = parseAmount(body.amount, body.currency);
    const { pipeline, stage } = await this.entryStage(tenant, viewer, body.pipelineId, body.stageId, options.session);
    const req_ = stage.requirements ?? {};
    if (req_.amount && !amountMinor) throw Errors.validation([{ path: 'body.amount', message: `“${stage.name}” requires a deal amount` }]);
    if (req_.expectedCloseDate && !body.expectedCloseDate) throw Errors.validation([{ path: 'body.expectedCloseDate', message: `“${stage.name}” requires an expected close date` }]);
    if (req_.primaryContact && !body.primaryContactId) throw Errors.validation([{ path: 'body.primaryContactId', message: `“${stage.name}” requires a primary contact` }]);

    const _id = new Types.ObjectId();
    const now = new Date();
    const sourceType = options.sourceLeadId || leadIds.length ? 'LEAD' : (body.source?.type ?? 'MANUAL');
    const run = async (session: ClientSession) => {
      await DealModel.create(
        [
          {
            _id,
            organizationId: tenant.organizationId,
            title: body.title,
            searchTitle: body.title.toLowerCase(),
            description: body.description ?? null,
            companyId: body.companyId ? new Types.ObjectId(body.companyId) : null,
            primaryContactId: body.primaryContactId ? new Types.ObjectId(body.primaryContactId) : null,
            contactIds,
            pipelineId: pipeline._id,
            stageId: stage._id,
            status: 'OPEN',
            ownerId,
            amountMinor,
            currency: body.currency,
            expectedCloseDate: body.expectedCloseDate ?? null,
            probability: body.probability ?? stage.probability,
            probabilityOverridden: body.probability !== undefined,
            source: { type: sourceType, leadId: options.sourceLeadId ?? leadIds[0] ?? null, note: body.source?.note ?? null },
            leadIds,
            competitor: body.competitor ?? null,
            tags: body.tags ?? [],
            customFields: body.customFields ?? {},
            stageHistory: [{ fromPipelineId: null, fromStageId: null, fromStageName: null, toPipelineId: pipeline._id, toStageId: stage._id, toStageName: stage.name, fromStatus: null, toStatus: 'OPEN', kind: 'CREATE', changedBy: viewer.oid, changedAt: now, note: null, amountMinor }],
            stageEnteredAt: now,
            createdBy: viewer.oid,
            updatedBy: viewer.oid,
          },
        ],
        { session },
      );
      await this.activity.record(
        tenant,
        {
          type: 'DEAL_CREATED',
          actorId: viewer.oid,
          primary: { type: 'deal', id: _id },
          links: [...(body.companyId ? [{ type: 'company' as const, id: body.companyId }] : []), ...contactIds.map((id) => ({ type: 'contact' as const, id })), ...leadIds.map((id) => ({ type: 'lead' as const, id }))],
          data: { stage: stage.name, pipeline: pipeline.name },
        },
        session,
      );
    };
    if (options.session) await run(options.session);
    else await withTransaction(run);
    if (options.audit !== false) {
      await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.DEAL_CREATE, resourceType: 'Deal', resourceId: _id, metadata: { pipelineId: String(pipeline._id), stageId: String(stage._id), currency: body.currency, amountMinor, source: sourceType } });
    }
    return _id;
  }

  async update(req: Request, tenant: TenantContext, viewer: CrmViewer, id: string, body: UpdateDealInput): Promise<DealDto> {
    const deal = await this.load(tenant, viewer, id);
    if (deal.archivedAt) throw Errors.conflict('Archived deals cannot be edited');
    const set: Record<string, unknown> = {};
    const changed: string[] = [];
    if (body.title && body.title !== deal.title) {
      Object.assign(set, { title: body.title, searchTitle: body.title.toLowerCase() });
      changed.push('title');
    }
    if (body.description !== undefined) {
      set.description = body.description ?? null;
      changed.push('description');
    }
    if (body.companyId !== undefined && String(body.companyId) !== String(deal.companyId)) {
      if (body.companyId) await assertVisible(tenant, viewer, 'company', body.companyId, 'body.companyId');
      set.companyId = body.companyId ? new Types.ObjectId(body.companyId) : null;
      changed.push('companyId');
    }
    if (body.primaryContactId !== undefined && String(body.primaryContactId) !== String(deal.primaryContactId)) {
      if (body.primaryContactId) await assertVisible(tenant, viewer, 'contact', body.primaryContactId, 'body.primaryContactId');
      set.primaryContactId = body.primaryContactId ? new Types.ObjectId(body.primaryContactId) : null;
      changed.push('primaryContactId');
    }
    if (body.contactIds) {
      // Contacts the member cannot see stay linked; only visible ones can be added or removed.
      const hidden = await this.hiddenIds(tenant, viewer, deal.contactIds);
      const visible = await assertVisibleMany(tenant, viewer, 'contact', body.contactIds, 'body.contactIds');
      set.contactIds = [...hidden, ...visible];
      changed.push('contactIds');
    }
    const currency = body.currency ?? deal.currency;
    const amountMinor = body.amount !== undefined ? parseAmount(body.amount, currency) : deal.amountMinor !== null && body.currency && body.currency !== deal.currency ? null : deal.amountMinor;
    if (body.currency && body.currency !== deal.currency) {
      if (deal.amountMinor !== null && body.amount === undefined) throw Errors.validation([{ path: 'body.amount', message: 'Changing the currency requires re-entering the amount' }]);
      set.currency = body.currency;
      changed.push('currency');
    }
    if (amountMinor !== deal.amountMinor) {
      set.amountMinor = amountMinor;
      changed.push('amount');
    }
    if (body.expectedCloseDate !== undefined && (body.expectedCloseDate ?? null) !== deal.expectedCloseDate) {
      set.expectedCloseDate = body.expectedCloseDate ?? null;
      changed.push('expectedCloseDate');
    }
    if (body.probability !== undefined) {
      if (!tenant.permissions.includes(PERMISSIONS.DEALS_SET_PROBABILITY)) throw Errors.forbidden('Setting a deal probability requires the probability permission');
      if (deal.status !== 'OPEN') throw Errors.conflict('Probability is fixed for closed deals (won 100%, lost 0%)');
      if (body.probability === null) {
        const pipeline = await PipelineModel.findOne({ _id: deal.pipelineId, organizationId: tenant.organizationId }).lean<Pipeline>();
        set.probability = pipeline?.stages.find((s) => s._id.equals(deal.stageId))?.probability ?? deal.probability;
        set.probabilityOverridden = false;
      } else {
        set.probability = body.probability;
        set.probabilityOverridden = true;
      }
      changed.push('probability');
    }
    if (body.source) {
      set.source = { ...deal.source, type: body.source.type, note: body.source.note ?? null };
      changed.push('source');
    }
    if (body.competitor !== undefined) {
      set.competitor = body.competitor ?? null;
      changed.push('competitor');
    }
    if (body.tags) {
      set.tags = body.tags;
      changed.push('tags');
    }
    if (body.customFields) {
      set.customFields = { ...deal.customFields, ...body.customFields };
      changed.push('customFields');
    }
    if (!changed.length) return this.detail(tenant, viewer, id);
    set.updatedBy = viewer.oid;
    await withTransaction(async (session) => {
      const result = await DealModel.updateOne({ _id: deal._id, organizationId: tenant.organizationId, version: body.version }, { $set: set, $inc: { version: 1 } }).session(session);
      if (result.matchedCount !== 1) throw Errors.conflict('The deal was changed by someone else. Reload and try again.');
      await this.activity.record(tenant, { type: 'DEAL_UPDATED', actorId: viewer.oid, primary: { type: 'deal', id: deal._id }, data: { fields: changed } }, session);
    });
    // Amounts are business data, not personal data: before/after are audited for traceability.
    await this.ctx.audit.recordFromRequest(req, {
      action: AUDIT_ACTIONS.DEAL_UPDATE,
      resourceType: 'Deal',
      resourceId: id,
      metadata: { fields: changed, ...(changed.includes('amount') || changed.includes('currency') ? { amountBefore: deal.amountMinor, amountAfter: amountMinor, currencyBefore: deal.currency, currencyAfter: currency } : {}) },
    });
    return this.detail(tenant, viewer, id);
  }

  private async hiddenIds(tenant: TenantContext, viewer: CrmViewer, ids: Types.ObjectId[]) {
    if (viewer.all || !ids.length) return [];
    const { ContactModel } = await import('./models/contact.model');
    const visible = await ContactModel.find(withAccess({ organizationId: tenant.organizationId, _id: { $in: ids } }, ownedAccess(viewer)), { _id: 1 }).lean();
    const set = new Set(visible.map((v) => String(v._id)));
    return ids.filter((id) => !set.has(String(id)));
  }

  /** The only way a deal changes stage or status. */
  async transition(req: Request, tenant: TenantContext, viewer: CrmViewer, id: string, body: DealTransitionInput): Promise<DealDto> {
    const deal = await this.load(tenant, viewer, id);
    if (deal.archivedAt) throw Errors.conflict('Archived deals cannot change stage');
    const fromPipeline = await PipelineModel.findOne({ _id: deal.pipelineId, organizationId: tenant.organizationId }).lean<Pipeline>();
    const toPipeline = body.pipelineId && body.pipelineId !== String(deal.pipelineId) ? (await this.pipelines.get(tenant, body.pipelineId)).toObject() : fromPipeline;
    if (!fromPipeline || !toPipeline) throw Errors.notFound('Pipeline');
    if (!toPipeline.isActive) throw Errors.conflict('The target pipeline is inactive');
    const fromStage = fromPipeline.stages.find((s) => s._id.equals(deal.stageId));
    const toStage = toPipeline.stages.find((s) => String(s._id) === body.stageId);
    if (!fromStage) throw Errors.conflict('The deal’s current stage no longer exists');
    if (!toStage) throw Errors.validation([{ path: 'body.stageId', message: 'The stage does not belong to the pipeline' }]);

    const result = evaluateTransition(
      { status: deal.status, stageId: String(deal.stageId), amountMinor: deal.amountMinor, expectedCloseDate: deal.expectedCloseDate, primaryContactId: deal.primaryContactId ? String(deal.primaryContactId) : null, probability: deal.probability, probabilityOverridden: deal.probabilityOverridden },
      toDefinition(fromStage),
      toDefinition(toStage),
      { actualCloseDate: body.actualCloseDate ?? null, lostReason: body.lostReason ?? null, today: this.today(tenant) },
    );
    if (!result.ok) throw Errors.validation([{ path: result.code === 'LOST_REASON_REQUIRED' ? 'body.lostReason' : result.code.startsWith('CLOSE_DATE') ? 'body.actualCloseDate' : 'body.stageId', message: result.message }]);

    const now = new Date();
    const change: StageChange = {
      fromPipelineId: deal.pipelineId,
      fromStageId: deal.stageId,
      fromStageName: fromStage.name,
      toPipelineId: toPipeline._id,
      toStageId: toStage._id,
      toStageName: toStage.name,
      fromStatus: deal.status,
      toStatus: result.status,
      kind: result.kind,
      changedBy: viewer.oid,
      changedAt: now,
      note: body.note ?? null,
      amountMinor: deal.amountMinor,
    };
    const set: Record<string, unknown> = {
      pipelineId: toPipeline._id,
      stageId: toStage._id,
      status: result.status,
      probability: result.probability,
      actualCloseDate: result.actualCloseDate,
      lostReason: result.lostReason,
      stageEnteredAt: now,
      closedAt: result.status === 'OPEN' ? null : now,
      updatedBy: viewer.oid,
      ...(result.kind === 'REOPEN' && { probabilityOverridden: false }),
      ...(body.competitor !== undefined && { competitor: body.competitor }),
    };
    await withTransaction(async (session) => {
      const updated = await DealModel.updateOne(
        { _id: deal._id, organizationId: tenant.organizationId, version: body.version },
        { $set: set, $push: { stageHistory: change }, $inc: { version: 1, ...(result.kind === 'REOPEN' && { reopenCount: 1 }) } },
      ).session(session);
      if (updated.matchedCount !== 1) throw Errors.conflict('The deal was changed by someone else. Reload and try again.');
      const type = result.kind === 'WIN' ? 'DEAL_WON' : result.kind === 'LOSE' ? 'DEAL_LOST' : result.kind === 'REOPEN' ? 'DEAL_REOPENED' : 'DEAL_STAGE_CHANGED';
      await this.activity.record(
        tenant,
        {
          type,
          actorId: viewer.oid,
          primary: { type: 'deal', id: deal._id },
          links: [...(deal.companyId ? [{ type: 'company' as const, id: deal.companyId }] : []), ...deal.contactIds.map((c) => ({ type: 'contact' as const, id: c }))],
          data: { from: fromStage.name, to: toStage.name, ...(result.kind === 'LOSE' && { lostReason: result.lostReason }), ...(body.note && { note: body.note }) },
        },
        session,
      );
    });
    const action = result.kind === 'WIN' ? AUDIT_ACTIONS.DEAL_WON : result.kind === 'LOSE' ? AUDIT_ACTIONS.DEAL_LOST : result.kind === 'REOPEN' ? AUDIT_ACTIONS.DEAL_REOPEN : AUDIT_ACTIONS.DEAL_STAGE_CHANGE;
    await this.ctx.audit.recordFromRequest(req, {
      action,
      resourceType: 'Deal',
      resourceId: id,
      metadata: { fromStageId: String(deal.stageId), toStageId: String(toStage._id), pipelineChanged: !toPipeline._id.equals(deal.pipelineId), status: result.status, amountMinor: deal.amountMinor, currency: deal.currency },
    });
    return this.detail(tenant, viewer, id);
  }

  /** Archive (soft delete). Won deals are financial history and cannot be archived. */
  async archive(req: Request, tenant: TenantContext, viewer: CrmViewer, id: string, version: number) {
    const deal = await this.load(tenant, viewer, id);
    if (deal.status === 'WON') throw Errors.conflict('Won deals are financial history and cannot be archived. Reopen the deal first if it was closed by mistake.');
    const result = await DealModel.updateOne({ _id: deal._id, organizationId: tenant.organizationId, version, archivedAt: null }, { $set: { archivedAt: new Date(), updatedBy: viewer.oid }, $inc: { version: 1 } });
    if (result.matchedCount !== 1) throw Errors.conflict('The deal was changed by someone else or is already archived.');
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.DEAL_ARCHIVE, resourceType: 'Deal', resourceId: id, metadata: { status: deal.status } });
  }

  // ── Reading ───────────────────────────────────────────────────────────────

  filter(tenant: TenantContext, viewer: CrmViewer, q: Partial<DealsExportQuery>) {
    const filter: Record<string, unknown> = { organizationId: tenant.organizationId };
    if (!q.includeArchived) filter.archivedAt = null;
    if (q.search) filter.searchTitle = { $regex: escapeRegex(q.search.trim().toLowerCase()) };
    if (q.pipelineId) filter.pipelineId = new Types.ObjectId(q.pipelineId);
    if (q.stageIds?.length) filter.stageId = { $in: q.stageIds.map((s) => new Types.ObjectId(s)) };
    if (q.statuses?.length) filter.status = { $in: q.statuses };
    if (q.currency) filter.currency = q.currency;
    if (q.companyId) filter.companyId = new Types.ObjectId(q.companyId);
    if (q.contactId) filter.contactIds = new Types.ObjectId(q.contactId);
    if (q.owners?.length) {
      const ids = q.owners.filter((o) => o !== 'unassigned' && o !== 'me').map((o) => new Types.ObjectId(o));
      if (q.owners.includes('me')) ids.push(viewer.oid);
      filter.ownerId = { $in: [...ids, ...(q.owners.includes('unassigned') ? [null] : [])] };
    }
    if (q.expectedFrom || q.expectedTo) filter.expectedCloseDate = { ...(q.expectedFrom && { $gte: q.expectedFrom }), ...(q.expectedTo && { $lte: q.expectedTo }) };
    if (q.currency && (q.amountMin || q.amountMax)) {
      filter.amountMinor = {
        ...(q.amountMin && { $gte: parseAmount(q.amountMin, q.currency, 'query.amountMin') }),
        ...(q.amountMax && { $lte: parseAmount(q.amountMax, q.currency, 'query.amountMax') }),
      };
    }
    return withAccess(filter, ownedAccess(viewer));
  }

  private async items(tenant: TenantContext, viewer: CrmViewer, deals: Deal[]): Promise<DealListItemDto[]> {
    const pipelineIds = [...new Set(deals.map((d) => String(d.pipelineId)))];
    const [pipelines, refs] = await Promise.all([
      pipelineIds.length ? PipelineModel.find({ organizationId: tenant.organizationId, _id: { $in: pipelineIds } }).lean<Pipeline[]>() : [],
      new RefResolver(tenant, viewer).load({ users: deals.map((d) => d.ownerId), companies: deals.map((d) => d.companyId), contacts: deals.map((d) => d.primaryContactId) }),
    ]);
    return deals.map((d) => {
      const p = pipelines.find((x) => x._id.equals(d.pipelineId));
      const s = p?.stages.find((x) => x._id.equals(d.stageId));
      return {
        id: String(d._id),
        title: d.title,
        company: refs.company(d.companyId),
        primaryContact: refs.contact(d.primaryContactId),
        pipeline: { id: String(d.pipelineId), name: p?.name ?? 'Pipeline' },
        stage: { id: String(d.stageId), name: s?.name ?? 'Stage', category: s?.category ?? 'OPEN' },
        status: d.status,
        owner: refs.user(d.ownerId),
        amount: money(d.amountMinor, d.currency),
        weighted: weighted(d.amountMinor, d.probability, d.currency),
        currency: d.currency,
        probability: d.probability,
        expectedCloseDate: d.expectedCloseDate,
        actualCloseDate: d.actualCloseDate,
        archived: Boolean(d.archivedAt),
        updatedAt: d.updatedAt.toISOString(),
        version: d.version,
      };
    });
  }

  async list(tenant: TenantContext, viewer: CrmViewer, q: DealsQuery): Promise<Paginated<DealListItemDto>> {
    const filter = this.filter(tenant, viewer, q);
    const sortField = { title: 'searchTitle', amount: 'amountMinor', expectedCloseDate: 'expectedCloseDate', probability: 'probability', createdAt: 'createdAt', updatedAt: 'updatedAt' }[q.sort];
    const dir = q.order === 'asc' ? 1 : -1;
    const [rows, total] = await Promise.all([
      DealModel.find(filter, { stageHistory: 0 }).sort({ [sortField]: dir, _id: dir }).skip((q.page - 1) * q.limit).limit(q.limit).lean<Deal[]>(),
      DealModel.countDocuments(filter),
    ]);
    return paginated(await this.items(tenant, viewer, rows), q.page, q.limit, total);
  }

  /** Kanban data: one column per active stage (open deals + recently closed in won/lost). */
  async board(tenant: TenantContext, viewer: CrmViewer, q: { pipelineId?: string | undefined; owners?: string[] | undefined; currency?: string | undefined }): Promise<BoardDto> {
    await this.pipelines.ensureDefault(tenant, viewer.oid);
    const pipeline = q.pipelineId ? (await this.pipelines.get(tenant, q.pipelineId)).toObject() : await this.pipelines.defaultPipeline(tenant);
    if (!pipeline) throw Errors.notFound('Pipeline');
    const pipelineDto = await this.pipelines.detail(tenant, String(pipeline._id));
    const cutoff = new Date(Date.now() - 30 * 86_400_000);
    const filter = this.filter(tenant, viewer, { pipelineId: String(pipeline._id), owners: q.owners, currency: q.currency });
    const deals = await DealModel.find({ ...filter, $or: [{ status: 'OPEN' }, { closedAt: { $gte: cutoff } }] }, { stageHistory: 0 }).sort({ updatedAt: -1 }).limit(1000).lean<Deal[]>();
    const items = await this.items(tenant, viewer, deals);
    const PER_COLUMN = 100;
    return {
      pipeline: pipelineDto,
      columns: pipelineDto.stages
        .filter((s) => !s.archived)
        .map((stage) => {
          const inStage = items.filter((d) => d.stage.id === stage.id);
          const byCurrency = new Map<string, { count: number; amount: number; weighted: number }>();
          for (const d of inStage) {
            const t = byCurrency.get(d.currency) ?? { count: 0, amount: 0, weighted: 0 };
            t.count += 1;
            t.amount += d.amount?.minor ?? 0;
            t.weighted += d.weighted?.minor ?? 0;
            byCurrency.set(d.currency, t);
          }
          return {
            stage,
            deals: inStage.slice(0, PER_COLUMN),
            truncated: inStage.length > PER_COLUMN,
            totals: [...byCurrency.entries()].map(([currency, t]) => ({ currency, count: t.count, amount: moneyOf(t.amount, currency), weighted: moneyOf(t.weighted, currency) })),
          };
        }),
    };
  }

  async detail(tenant: TenantContext, viewer: CrmViewer, id: string): Promise<DealDto> {
    const d = await this.load(tenant, viewer, id);
    const [item] = await this.items(tenant, viewer, [d]);
    const org = tenant.organizationId;
    const originLeadId = d.source.leadId ?? d.leadIds[0] ?? null;
    const [leads, visibleLeads, originLead, refs] = await Promise.all([
      d.leadIds.length ? LeadModel.find({ organizationId: org, _id: { $in: d.leadIds } }).lean<Lead[]>() : [],
      d.leadIds.length ? LeadModel.find(withAccess({ organizationId: org, _id: { $in: d.leadIds } }, ownedAccess(viewer)), { _id: 1 }).lean() : [],
      originLeadId ? LeadModel.findOne({ organizationId: org, _id: originLeadId }, { attribution: 1, attributionByModel: 1 }).lean<Lead>() : null,
      new RefResolver(tenant, viewer).load({ users: [d.createdBy, ...d.sharedWith, ...d.stageHistory.map((h) => h.changedBy)], contacts: d.contactIds }),
    ]);
    const campaignIds = [originLead?.attribution.campaignId, originLead?.attributionByModel?.FIRST_TOUCH.campaignId, originLead?.attributionByModel?.LAST_TOUCH.campaignId].filter(Boolean).map(String);
    const campaigns = campaignIds.length ? await CampaignModel.find({ organizationId: org, _id: { $in: campaignIds } }, { name: 1 }).lean() : [];
    const campaign = (cid: Types.ObjectId | null | undefined) => (cid ? { id: String(cid), name: campaigns.find((c) => c._id.equals(cid))?.name ?? 'Campaign' } : null);
    return {
      ...item!,
      description: d.description,
      contacts: d.contactIds.map((c) => refs.contact(c)).filter((c): c is NonNullable<typeof c> => Boolean(c)),
      sharedWith: d.sharedWith.map((u) => refs.user(u)!).filter(Boolean),
      probabilityOverridden: d.probabilityOverridden,
      source: { type: d.source.type, leadId: d.source.leadId ? String(d.source.leadId) : null, note: d.source.note },
      leads: await leadLinks(org, leads, new Set(visibleLeads.map((l) => String(l._id)))),
      attribution: {
        leadId: originLeadId ? String(originLeadId) : null,
        original: originLead ? { status: originLead.attribution.status, confidence: originLead.attribution.confidence, channel: originLead.attribution.channel, campaign: campaign(originLead.attribution.campaignId) } : null,
        firstTouch: originLead?.attributionByModel ? { status: originLead.attributionByModel.FIRST_TOUCH.status, campaign: campaign(originLead.attributionByModel.FIRST_TOUCH.campaignId) } : null,
        lastTouch: originLead?.attributionByModel ? { status: originLead.attributionByModel.LAST_TOUCH.status, campaign: campaign(originLead.attributionByModel.LAST_TOUCH.campaignId) } : null,
        dealSource: { type: d.source.type, note: d.source.note },
      },
      lostReason: d.lostReason,
      competitor: d.competitor,
      tags: d.tags,
      customFields: d.customFields ?? {},
      stageHistory: [...d.stageHistory].reverse().map((h) => ({
        kind: h.kind,
        from: h.fromStageName,
        to: h.toStageName,
        fromStatus: h.fromStatus,
        toStatus: h.toStatus,
        by: refs.user(h.changedBy),
        at: new Date(h.changedAt).toISOString(),
        note: h.note,
        amount: money(h.amountMinor, d.currency),
      })),
      stageEnteredAt: d.stageEnteredAt.toISOString(),
      createdBy: refs.user(d.createdBy),
      createdAt: d.createdAt.toISOString(),
    };
  }

  async export(req: Request, tenant: TenantContext, viewer: CrmViewer, q: DealsExportQuery) {
    const rows = await DealModel.find(this.filter(tenant, viewer, q), { stageHistory: 0 }).sort({ updatedAt: -1 }).limit(10_000).lean<Deal[]>();
    const items = await this.items(tenant, viewer, rows);
    const csv = toCsv(
      ['Deal ID', 'Title', 'Pipeline', 'Stage', 'Status', 'Amount', 'Currency', 'Probability %', 'Weighted amount', 'Expected close', 'Actual close', 'Company', 'Owner', 'Source', 'Lost reason', 'Created', 'Updated'],
      items.map((d, i) => [d.id, d.title, d.pipeline.name, d.stage.name, d.status, d.amount?.value, d.currency, d.probability, d.weighted?.value, d.expectedCloseDate, d.actualCloseDate, d.company?.name, d.owner?.name, rows[i]!.source.type, rows[i]!.lostReason, rows[i]!.createdAt.toISOString(), d.updatedAt]),
    );
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.CRM_EXPORT, resourceType: 'Deal', metadata: { type: 'deals', rows: rows.length, filters: { ...q, search: q.search ? '[search]' : undefined } } });
    return { filename: `deals_${new Date().toISOString().slice(0, 10)}.csv`, csv };
  }
}

export { weightedMinor };
