import type { Request } from 'express';
import { Types, type ClientSession } from 'mongoose';
import { AUDIT_ACTIONS, DEFAULT_PIPELINE_TEMPLATE, validateStages } from '@mp/shared';
import type { PipelineDto } from '@mp/types';
import type { CreatePipelineInput, UpdateStagesInput } from '@mp/validators';
import type { AppContext } from '../../app-context';
import { withTransaction } from '../../lib/database';
import { Errors } from '../../lib/errors';
import type { TenantScope } from '../../lib/mongoose/tenant-repository';
import { DealModel } from './models/deal.model';
import { PipelineModel, type Pipeline, type PipelineStage } from './models/pipeline.model';

const isDuplicateKey = (error: unknown) => (error as { code?: number })?.code === 11000;

/**
 * Pipelines and stages. An organization gets an editable starter pipeline the first time it
 * uses deals (a template, not a mandatory pipeline). Stages are archived, never deleted.
 */
export class PipelineService {
  constructor(private readonly ctx: AppContext) {}

  /** Creates the starter pipeline if the organization has none (idempotent under races). */
  async ensureDefault(scope: TenantScope, actorId: Types.ObjectId | null): Promise<void> {
    if (await PipelineModel.exists({ organizationId: scope.organizationId })) return;
    try {
      await PipelineModel.create({
        organizationId: scope.organizationId,
        name: 'Sales pipeline',
        description: 'Starter pipeline. Rename it, change its stages or add more pipelines.',
        isDefault: true,
        stages: DEFAULT_PIPELINE_TEMPLATE.map((s) => ({ ...s, archived: false })),
        createdBy: actorId,
      });
    } catch (error) {
      if (!isDuplicateKey(error)) throw error;
    }
  }

  async get(scope: TenantScope, id: string | Types.ObjectId, session?: ClientSession) {
    const query = PipelineModel.findOne({ _id: new Types.ObjectId(String(id)), organizationId: scope.organizationId });
    const pipeline = await (session ? query.session(session) : query);
    if (!pipeline) throw Errors.notFound('Pipeline');
    return pipeline;
  }

  async defaultPipeline(scope: TenantScope) {
    return PipelineModel.findOne({ organizationId: scope.organizationId, isDefault: true }).lean<Pipeline>();
  }

  /** Deal counts per stage (open / total) in one aggregation. */
  private async stageCounts(scope: TenantScope, pipelineIds: Types.ObjectId[]) {
    const rows = await DealModel.aggregate<{ _id: { p: Types.ObjectId; s: Types.ObjectId }; open: number; total: number }>([
      { $match: { organizationId: scope.organizationId, pipelineId: { $in: pipelineIds }, archivedAt: null } },
      { $group: { _id: { p: '$pipelineId', s: '$stageId' }, open: { $sum: { $cond: [{ $eq: ['$status', 'OPEN'] }, 1, 0] } }, total: { $sum: 1 } } },
    ]);
    return (p: Types.ObjectId, s: Types.ObjectId) => rows.find((r) => r._id.p.equals(p) && r._id.s.equals(s)) ?? { open: 0, total: 0 };
  }

  toDto(p: Pipeline, counts: (p: Types.ObjectId, s: Types.ObjectId) => { open: number; total: number }): PipelineDto {
    return {
      id: String(p._id),
      name: p.name,
      description: p.description,
      isActive: p.isActive,
      isDefault: p.isDefault,
      version: p.version,
      stages: [...p.stages]
        .sort((a, b) => a.order - b.order)
        .map((s) => ({ id: String(s._id), name: s.name, category: s.category, probability: s.probability, order: s.order, archived: s.archived, requirements: s.requirements ?? {}, openDeals: counts(p._id, s._id).open, totalDeals: counts(p._id, s._id).total })),
    };
  }

  async list(scope: TenantScope, actorId: Types.ObjectId): Promise<PipelineDto[]> {
    await this.ensureDefault(scope, actorId);
    const pipelines = await PipelineModel.find({ organizationId: scope.organizationId }).sort({ isDefault: -1, name: 1 }).lean<Pipeline[]>();
    const counts = await this.stageCounts(scope, pipelines.map((p) => p._id));
    return pipelines.map((p) => this.toDto(p, counts));
  }

  async detail(scope: TenantScope, id: string): Promise<PipelineDto> {
    const p = (await this.get(scope, id)).toObject() as Pipeline;
    return this.toDto(p, await this.stageCounts(scope, [p._id]));
  }

  async create(req: Request, scope: TenantScope, actorId: Types.ObjectId, body: CreatePipelineInput): Promise<PipelineDto> {
    const stages = (body.stages ?? DEFAULT_PIPELINE_TEMPLATE.map((s) => ({ ...s, archived: false }))).map((s, order) => ({ name: s.name, category: s.category, probability: s.probability, archived: s.archived ?? false, requirements: s.requirements ?? {}, order }));
    const problems = validateStages(stages);
    if (problems.length) throw Errors.validation(problems.map((message) => ({ path: 'body.stages', message })));
    const _id = new Types.ObjectId();
    await withTransaction(async (session) => {
      if (body.isDefault) await PipelineModel.updateMany({ organizationId: scope.organizationId, isDefault: true }, { $set: { isDefault: false } }).session(session);
      await PipelineModel.create([{ _id, organizationId: scope.organizationId, name: body.name, description: body.description ?? null, isDefault: Boolean(body.isDefault), stages, createdBy: actorId }], { session });
    });
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.PIPELINE_CREATE, resourceType: 'Pipeline', resourceId: _id, metadata: { stages: stages.length, isDefault: Boolean(body.isDefault) } });
    return this.detail(scope, String(_id));
  }

  async update(req: Request, scope: TenantScope, id: string, body: { name?: string | undefined; description?: string | null | undefined; isActive?: boolean | undefined; isDefault?: true | undefined; version: number }): Promise<PipelineDto> {
    const changed: string[] = [];
    await withTransaction(async (session) => {
      const p = await this.get(scope, id, session);
      if (p.version !== body.version) throw Errors.conflict('The pipeline was changed by someone else. Reload and try again.');
      if (body.name && body.name !== p.name) {
        p.name = body.name;
        changed.push('name');
      }
      if (body.description !== undefined) {
        p.description = body.description ?? null;
        changed.push('description');
      }
      if (body.isActive !== undefined && body.isActive !== p.isActive) {
        if (!body.isActive && p.isDefault) throw Errors.conflict('The default pipeline cannot be deactivated. Make another pipeline the default first.');
        p.isActive = body.isActive;
        changed.push('isActive');
      }
      if (body.isDefault && !p.isDefault) {
        if (!p.isActive) throw Errors.conflict('Activate the pipeline before making it the default');
        await PipelineModel.updateMany({ organizationId: scope.organizationId, isDefault: true }, { $set: { isDefault: false } }).session(session);
        p.isDefault = true;
        changed.push('isDefault');
      }
      if (!changed.length) return;
      p.version += 1;
      await p.save({ session });
    });
    if (changed.length) await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.PIPELINE_UPDATE, resourceType: 'Pipeline', resourceId: id, metadata: { fields: changed } });
    return this.detail(scope, id);
  }

  /**
   * Replaces the ordered stage list. Existing stages must all be present (archive instead of
   * removing). Archiving a stage with open deals requires a migration target; changing the
   * category of a stage that holds deals is refused; probability changes flow to open deals
   * whose probability was not overridden.
   */
  async updateStages(req: Request, scope: TenantScope, actorId: Types.ObjectId, id: string, body: UpdateStagesInput): Promise<PipelineDto> {
    let migrated = 0;
    await withTransaction(async (session) => {
      const p = await this.get(scope, id, session);
      if (p.version !== body.version) throw Errors.conflict('The pipeline was changed by someone else. Reload and try again.');
      const existing = new Map(p.stages.map((s) => [String(s._id), s]));
      const given = new Set(body.stages.filter((s) => s.id).map((s) => s.id!));
      for (const stageId of given) if (!existing.has(stageId)) throw Errors.validation([{ path: 'body.stages', message: 'A stage id does not belong to this pipeline' }]);
      const missing = [...existing.keys()].filter((sid) => !given.has(sid));
      if (missing.length) throw Errors.validation([{ path: 'body.stages', message: 'Stages cannot be removed; archive them instead' }]);
      const problems = validateStages(body.stages.map((s) => ({ name: s.name, category: s.category, probability: s.probability, archived: s.archived })));
      if (problems.length) throw Errors.validation(problems.map((message) => ({ path: 'body.stages', message })));

      const counts = await DealModel.aggregate<{ _id: Types.ObjectId; open: number; total: number }>([
        { $match: { organizationId: scope.organizationId, pipelineId: p._id } },
        { $group: { _id: '$stageId', open: { $sum: { $cond: [{ $and: [{ $eq: ['$status', 'OPEN'] }, { $eq: ['$archivedAt', null] }] }, 1, 0] } }, total: { $sum: 1 } } },
      ]).session(session);
      const countOf = (sid: string) => counts.find((c) => String(c._id) === sid) ?? { open: 0, total: 0 };

      const next: PipelineStage[] = body.stages.map((s, order) => ({
        _id: s.id ? new Types.ObjectId(s.id) : new Types.ObjectId(),
        name: s.name,
        category: s.category,
        probability: s.probability,
        order,
        archived: s.archived,
        requirements: s.requirements ?? {},
      }));
      const probabilityChanges: Array<{ stageId: Types.ObjectId; probability: number }> = [];
      for (const stage of next) {
        const before = existing.get(String(stage._id));
        if (!before) continue;
        if (before.category !== stage.category && countOf(String(stage._id)).total > 0) {
          throw Errors.conflict(`“${before.name}” has deals; its category cannot change. Create a new stage instead.`);
        }
        if (before.probability !== stage.probability && stage.category === 'OPEN') probabilityChanges.push({ stageId: stage._id, probability: stage.probability });
        if (!before.archived && stage.archived && countOf(String(stage._id)).open > 0) {
          const migration = body.migrations.find((m) => m.fromStageId === String(stage._id));
          const target = migration && next.find((t) => String(t._id) === migration.toStageId);
          if (!target || target.archived || target.category !== 'OPEN') {
            throw Errors.conflict(`“${before.name}” still has ${countOf(String(stage._id)).open} open deal(s). Choose an active open stage to move them to.`);
          }
          const now = new Date();
          const history = { fromPipelineId: p._id, fromStageId: stage._id, fromStageName: before.name, toPipelineId: p._id, toStageId: target._id, toStageName: target.name, fromStatus: 'OPEN' as const, toStatus: 'OPEN' as const, kind: 'STAGE_ARCHIVED' as const, changedBy: actorId, changedAt: now, note: `Stage “${before.name}” was archived`, amountMinor: null };
          const base = { organizationId: scope.organizationId, pipelineId: p._id, stageId: stage._id, status: 'OPEN' as const, archivedAt: null };
          const a = await DealModel.updateMany({ ...base, probabilityOverridden: false }, { $set: { stageId: target._id, probability: target.probability, stageEnteredAt: now }, $push: { stageHistory: history }, $inc: { version: 1 } }).session(session);
          const b = await DealModel.updateMany({ ...base, probabilityOverridden: true }, { $set: { stageId: target._id, stageEnteredAt: now }, $push: { stageHistory: history }, $inc: { version: 1 } }).session(session);
          migrated += a.modifiedCount + b.modifiedCount;
        }
      }
      for (const change of probabilityChanges) {
        await DealModel.updateMany(
          { organizationId: scope.organizationId, pipelineId: p._id, stageId: change.stageId, status: 'OPEN', probabilityOverridden: false },
          { $set: { probability: change.probability }, $inc: { version: 1 } },
        ).session(session);
      }
      p.stages = next as never;
      p.version += 1;
      await p.save({ session });
    });
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.PIPELINE_UPDATE, resourceType: 'Pipeline', resourceId: id, metadata: { fields: ['stages'], stages: body.stages.length, migratedDeals: migrated } });
    return this.detail(scope, id);
  }
}
