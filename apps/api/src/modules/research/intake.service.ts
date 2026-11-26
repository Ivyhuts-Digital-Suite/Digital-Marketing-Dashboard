import type { Request } from 'express';
import { Types } from 'mongoose';
import { AUDIT_ACTIONS, INTAKE_SOURCE_KINDS, INTAKE_SOURCE_LABELS, isOfficialIntake, PERMISSIONS } from '@mp/shared';
import type { IntakeOverviewDto, IntakeRecordDto } from '@mp/types';
import type { IntakeWriteInput } from '@mp/validators';
import type { AppContext } from '../../app-context';
import { Errors } from '../../lib/errors';
import { has } from '../ai/runtime/tenant';
import { UserModel } from '../users/user.model';
import { IntakeRecordModel, ResearchSessionModel, type IntakeRecord } from './models';
import type { ResearchActor } from './research.service';

const iso = (d: Date | null | undefined) => (d ? new Date(d).toISOString() : null);
const keyOf = (country: string) => country.trim().toLowerCase();

/**
 * Shared country and intake intelligence. Nothing is seeded or guessed: every record was entered by a
 * person with its source class, and anything that is not an official date is stored and shown as an
 * estimate (a month window, never an exact date). Research can be linked as the origin of a record.
 * Reusable by any objective.
 */
export class IntakeService {
  constructor(private readonly ctx: AppContext) {}

  private async dto(rows: IntakeRecord[]): Promise<IntakeRecordDto[]> {
    const ids = [...new Set(rows.flatMap((r) => [r.createdBy, r.verifiedBy]).filter(Boolean).map(String))];
    const users = ids.length ? await UserModel.find({ _id: { $in: ids } }, { name: 1 }).lean<Array<{ _id: Types.ObjectId; name: string }>>() : [];
    const name = new Map(users.map((u) => [String(u._id), u.name]));
    return rows.map((r) => ({
      id: String(r._id), country: r.country, university: r.university, program: r.program, name: r.name, kind: r.kind, kindLabel: INTAKE_SOURCE_LABELS[r.kind], estimated: !isOfficialIntake(r.kind),
      monthFrom: r.monthFrom, monthTo: r.monthTo, startDate: r.startDate, applicationDeadline: r.applicationDeadline, demandContext: r.demandContext, geography: r.geography, confidence: r.confidence,
      sourceUrl: r.sourceUrl, sourceTitle: r.sourceTitle, researchSessionId: r.researchSessionId ? String(r.researchSessionId) : null, lastVerifiedAt: iso(r.lastVerifiedAt),
      verifiedBy: r.verifiedBy ? (name.get(String(r.verifiedBy)) ?? null) : null, notes: r.notes,
      history: r.history.map((h) => ({ at: iso(h.at)!, by: h.by ? (name.get(String(h.by)) ?? null) : null, change: h.change })),
      createdBy: name.get(String(r.createdBy)) ?? null, createdAt: iso(r.createdAt)!, updatedAt: iso(r.updatedAt)!, version: r.version,
    }));
  }

  private assertRead(a: ResearchActor) {
    if (!has(a.tenant, PERMISSIONS.INTELLIGENCE_READ)) throw Errors.forbidden('You cannot view intake information');
  }
  private assertManage(a: ResearchActor) {
    if (!has(a.tenant, PERMISSIONS.INTELLIGENCE_MANAGE)) throw Errors.forbidden('You cannot change intake information');
  }

  /** Records for a country (optionally one university), official first. With nothing on file, the answer says so. */
  async overview(actor: ResearchActor, country: string, university?: string): Promise<IntakeOverviewDto> {
    this.assertRead(actor);
    const rows = await IntakeRecordModel.find({ organizationId: actor.tenant.organizationId, countryKey: keyOf(country), ...(university && { university: { $regex: `^${university.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, $options: 'i' } }) })
      .sort({ monthFrom: 1, name: 1 })
      .limit(200)
      .lean<IntakeRecord[]>();
    rows.sort((a, b) => Number(!isOfficialIntake(a.kind)) - Number(!isOfficialIntake(b.kind)) || a.monthFrom - b.monthFrom);
    const records = await this.dto(rows);
    const coverage = INTAKE_SOURCE_KINDS.map((kind) => ({ kind, label: INTAKE_SOURCE_LABELS[kind], count: rows.filter((r) => r.kind === kind).length }));
    const official = rows.filter((r) => isOfficialIntake(r.kind)).length;
    const note = rows.length === 0
      ? 'No intake information is on file for this country. Nothing is assumed: add records from official sources, or label estimates as estimates.'
      : official === 0
        ? 'Only estimates are on file. Treat these windows as indicative and confirm them against the university or the education authority before publishing dates.'
        : `${official} official record${official === 1 ? '' : 's'} on file${rows.length > official ? `, plus ${rows.length - official} estimate${rows.length - official === 1 ? '' : 's'}` : ''}.`;
    return { country, records, coverage, note };
  }

  private async checkResearch(actor: ResearchActor, id?: string): Promise<Types.ObjectId | null> {
    if (!id) return null;
    const exists = await ResearchSessionModel.exists({ _id: id, organizationId: actor.tenant.organizationId });
    if (!exists) throw Errors.notFound('Research session');
    return new Types.ObjectId(id);
  }

  async create(req: Request, actor: ResearchActor, input: IntakeWriteInput): Promise<IntakeRecordDto> {
    this.assertManage(actor);
    const official = isOfficialIntake(input.kind);
    const doc = await IntakeRecordModel.create({
      organizationId: actor.tenant.organizationId, country: input.country, countryKey: keyOf(input.country), university: input.university ?? null, program: input.program ?? null, name: input.name, kind: input.kind,
      monthFrom: input.monthFrom, monthTo: input.monthTo, startDate: input.startDate ?? null, applicationDeadline: input.applicationDeadline ?? null, demandContext: input.demandContext ?? null, geography: input.geography ?? null,
      confidence: input.confidence, sourceUrl: input.sourceUrl ?? null, sourceTitle: input.sourceTitle ?? null, researchSessionId: await this.checkResearch(actor, input.researchSessionId), notes: input.notes ?? null,
      // Only an official record is marked verified, and only by the person who entered it against its source.
      lastVerifiedAt: official ? new Date() : null, verifiedBy: official ? actor.userId : null,
      history: [{ at: new Date(), by: actor.userId, change: `Created as ${INTAKE_SOURCE_LABELS[input.kind].toLowerCase()}` }], createdBy: actor.userId,
    });
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.INTAKE_WRITE, resourceType: 'IntakeRecord', resourceId: doc._id, metadata: { event: 'created', kind: input.kind } });
    return (await this.dto([doc.toObject()]))[0]!;
  }

  async update(req: Request, actor: ResearchActor, id: string, input: IntakeWriteInput, version: number): Promise<IntakeRecordDto> {
    this.assertManage(actor);
    const org = actor.tenant.organizationId;
    const current = await IntakeRecordModel.findOne({ _id: id, organizationId: org }).lean<IntakeRecord>();
    if (!current) throw Errors.notFound('Intake record');
    if (current.version !== version) throw Errors.conflict('This record was changed somewhere else. Reload and try again.');
    const official = isOfficialIntake(input.kind);
    const changes = (['country', 'university', 'program', 'name', 'kind', 'monthFrom', 'monthTo', 'startDate', 'applicationDeadline', 'confidence', 'sourceUrl'] as const).filter((k) => String((input as Record<string, unknown>)[k] ?? '') !== String((current as unknown as Record<string, unknown>)[k] ?? ''));
    const saved = await IntakeRecordModel.findOneAndUpdate(
      { _id: id, organizationId: org, version },
      {
        $set: {
          country: input.country, countryKey: keyOf(input.country), university: input.university ?? null, program: input.program ?? null, name: input.name, kind: input.kind, monthFrom: input.monthFrom, monthTo: input.monthTo,
          startDate: input.startDate ?? null, applicationDeadline: input.applicationDeadline ?? null, demandContext: input.demandContext ?? null, geography: input.geography ?? null, confidence: input.confidence,
          sourceUrl: input.sourceUrl ?? null, sourceTitle: input.sourceTitle ?? null, researchSessionId: await this.checkResearch(actor, input.researchSessionId), notes: input.notes ?? null,
          lastVerifiedAt: official ? new Date() : null, verifiedBy: official ? actor.userId : null,
        },
        $push: { history: { $each: [{ at: new Date(), by: actor.userId, change: changes.length ? `Changed ${changes.join(', ')}` : 'Re-confirmed' }], $slice: -50 } },
        $inc: { version: 1 },
      },
      { returnDocument: 'after' },
    ).lean<IntakeRecord>();
    if (!saved) throw Errors.conflict('This record was changed somewhere else. Reload and try again.');
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.INTAKE_WRITE, resourceType: 'IntakeRecord', resourceId: saved._id, metadata: { event: 'updated', changed: changes } });
    return (await this.dto([saved]))[0]!;
  }

  async remove(req: Request, actor: ResearchActor, id: string): Promise<void> {
    this.assertManage(actor);
    const r = await IntakeRecordModel.deleteOne({ _id: id, organizationId: actor.tenant.organizationId });
    if (!r.deletedCount) throw Errors.notFound('Intake record');
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.INTAKE_WRITE, resourceType: 'IntakeRecord', resourceId: new Types.ObjectId(id), metadata: { event: 'deleted' } });
  }
}
