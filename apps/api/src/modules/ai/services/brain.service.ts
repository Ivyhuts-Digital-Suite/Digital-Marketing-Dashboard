import type { Request } from 'express';
import { Types } from 'mongoose';
import { AUDIT_ACTIONS, BRAIN_PROFILE_FIELDS, type BrainProfileField, type VerificationState } from '@mp/shared';
import type { BrainDto, BrainFieldDto, BrainItemDto, ProvenanceDto } from '@mp/types';
import type { BrainItemCreateInput, BrainItemUpdateInput, BrainProfileUpdateInput } from '@mp/validators';
import type { AppContext } from '../../../app-context';
import { AppError, Errors } from '../../../lib/errors';
import { RefResolver } from '../../crm/references';
import { AiContextService } from '../context/context.service';
import { BrainItemModel, BrainProfileModel, type BrainField, type BrainItem, type BrainProfile, type Provenance } from '../models/brain.models';
import { ResearchReportModel } from '../models/documents.models';
import { documentAccess, type AiActor } from '../runtime/tenant';
import { emitIntelligenceEvent } from '../../intelligence/events';

const iso = (d: Date | null | undefined) => (d ? new Date(d).toISOString() : null);

/**
 * Marketing Brain facts with provenance. Member edits are USER facts (verified); AI hypotheses
 * and research findings stay UNVERIFIED until a member verifies them, and editing an AI or
 * research fact turns it into a member-provided fact — a hypothesis never silently becomes one.
 */
export class BrainService {
  private readonly context: AiContextService;

  constructor(private readonly ctx: AppContext) {
    this.context = new AiContextService(ctx);
  }

  private async profile(organizationId: Types.ObjectId) {
    return (await BrainProfileModel.findOneAndUpdate({ organizationId }, { $setOnInsert: { organizationId } }, { upsert: true, returnDocument: 'after' }).lean<BrainProfile>())!;
  }

  private provenance(p: Provenance, refs: RefResolver): ProvenanceDto {
    return { origin: p.origin, verification: p.verification, sourceLabel: p.sourceLabel, sourceUrl: p.sourceUrl, sourceId: p.sourceId ? String(p.sourceId) : null, updatedAt: iso(p.updatedAt), updatedBy: refs.user(p.updatedBy), verifiedBy: refs.user(p.verifiedBy), verifiedAt: iso(p.verifiedAt) };
  }

  async get(actor: AiActor): Promise<BrainDto> {
    const org = actor.tenant.organizationId;
    const [profile, items, context, settings] = await Promise.all([
      this.profile(org),
      BrainItemModel.find({ organizationId: org, archivedAt: null }).sort({ kind: 1, createdAt: 1 }).limit(500).lean<BrainItem[]>(),
      this.context.forActor(actor).catch(() => null),
      (await import('../models/brain.models')).AiSettingsModel.findOne({ organizationId: org }).lean(),
    ]);
    const fields = profile.fields ?? {};
    const refs = await new RefResolver(actor.tenant, actor.viewer).load({ users: [...Object.values(fields).flatMap((f) => [f?.updatedBy, f?.verifiedBy]), ...items.flatMap((i) => [i.updatedBy, i.verifiedBy])] });
    const profileDtos: BrainFieldDto[] = BRAIN_PROFILE_FIELDS.map((field) => {
      const f = fields[field];
      return f ? { field, value: f.value, ...this.provenance(f, refs) } : { field, value: null, origin: 'USER', verification: 'UNVERIFIED', sourceLabel: null, sourceUrl: null, sourceId: null, updatedAt: null, updatedBy: null, verifiedBy: null, verifiedAt: null };
    });
    const itemDtos: BrainItemDto[] = items.map((i) => ({ id: String(i._id), kind: i.kind, title: i.title, description: i.description, attributes: i.attributes ?? {}, version: i.version, ...this.provenance(i, refs) }));
    const filled = profileDtos.filter((f) => f.value).length;
    const lastRefreshedAt = profile.refresh?.lastRefreshedAt ?? null;
    return {
      profile: profileDtos,
      items: itemDtos,
      version: profile.version,
      context,
      refresh: {
        status: profile.refresh?.status ?? 'NEVER',
        lastRefreshedAt: iso(lastRefreshedAt),
        lastError: profile.refresh?.lastError ?? null,
        taskId: profile.refresh?.taskId ? String(profile.refresh.taskId) : null,
        autoRefresh: settings?.brainAutoRefresh ?? true,
        stale: !lastRefreshedAt || Date.now() - new Date(lastRefreshedAt).getTime() > this.ctx.config.ai.brainRefreshHours * 3_600_000,
      },
      completeness: { filled, total: BRAIN_PROFILE_FIELDS.length, verified: profileDtos.filter((f) => f.value && f.verification === 'VERIFIED').length + itemDtos.filter((i) => i.verification === 'VERIFIED').length },
    };
  }

  async updateProfile(req: Request, actor: AiActor, body: BrainProfileUpdateInput) {
    const org = actor.tenant.organizationId;
    const profile = await this.profile(org);
    if (profile.version !== body.version) throw Errors.conflict('The Marketing Brain was changed by someone else. Reload and try again.');
    const now = new Date();
    const set: Record<string, unknown> = {};
    const unset: Record<string, ''> = {};
    const changed: string[] = [];
    for (const [key, value] of Object.entries(body.fields) as Array<[BrainProfileField, string | null | undefined]>) {
      if (value === undefined || (profile.fields?.[key]?.value ?? null) === value) continue;
      changed.push(key);
      if (value === null) unset[`fields.${key}`] = '';
      else set[`fields.${key}`] = { value, origin: 'USER', verification: 'VERIFIED', sourceLabel: 'Entered by a team member', sourceUrl: null, sourceId: null, updatedBy: actor.userId, updatedAt: now, verifiedBy: actor.userId, verifiedAt: now } satisfies BrainField;
    }
    if (!changed.length) return this.get(actor);
    const r = await BrainProfileModel.updateOne({ organizationId: org, version: body.version }, { ...(Object.keys(set).length && { $set: set }), ...(Object.keys(unset).length && { $unset: unset }), $inc: { version: 1 } });
    if (r.matchedCount !== 1) throw Errors.conflict('The Marketing Brain was changed by someone else. Reload and try again.');
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.AI_BRAIN_UPDATE, resourceType: 'MarketingBrain', resourceId: profile._id, metadata: { fields: changed } });
    await emitIntelligenceEvent(actor.tenant.organizationId, 'brain.updated', 'The Marketing Brain was updated').catch(() => undefined);
    return this.get(actor);
  }

  async verifyField(req: Request, actor: AiActor, field: BrainProfileField, state: VerificationState, version: number) {
    const org = actor.tenant.organizationId;
    const now = new Date();
    const r = await BrainProfileModel.updateOne(
      { organizationId: org, version, [`fields.${field}`]: { $exists: true } },
      { $set: { [`fields.${field}.verification`]: state, [`fields.${field}.verifiedBy`]: state === 'UNVERIFIED' ? null : actor.userId, [`fields.${field}.verifiedAt`]: state === 'UNVERIFIED' ? null : now }, $inc: { version: 1 } },
    );
    if (r.matchedCount !== 1) throw Errors.conflict('The field is empty or was changed by someone else');
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.AI_BRAIN_VERIFY, resourceType: 'MarketingBrain', metadata: { field, state } });
    await emitIntelligenceEvent(actor.tenant.organizationId, 'brain.updated', 'The Marketing Brain was updated').catch(() => undefined);
    return this.get(actor);
  }

  async createItem(req: Request, actor: AiActor, body: BrainItemCreateInput) {
    const now = new Date();
    const [item] = await BrainItemModel.create([{ organizationId: actor.tenant.organizationId, kind: body.kind, title: body.title, description: body.description ?? null, attributes: body.attributes ?? {}, origin: 'USER', verification: 'VERIFIED', sourceLabel: 'Entered by a team member', updatedBy: actor.userId, updatedAt: now, verifiedBy: actor.userId, verifiedAt: now, createdBy: actor.userId }]);
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.AI_BRAIN_ITEM_CREATE, resourceType: 'BrainItem', resourceId: item!._id, metadata: { kind: body.kind } });
    await emitIntelligenceEvent(actor.tenant.organizationId, 'brain.updated', 'The Marketing Brain was updated').catch(() => undefined);
    return { id: String(item!._id) };
  }

  private async item(actor: AiActor, id: string) {
    const item = await BrainItemModel.findOne({ _id: new Types.ObjectId(id), organizationId: actor.tenant.organizationId, archivedAt: null }).lean<BrainItem>();
    if (!item) throw Errors.notFound('Marketing Brain item');
    return item;
  }

  async updateItem(req: Request, actor: AiActor, id: string, body: BrainItemUpdateInput) {
    const item = await this.item(actor, id);
    const now = new Date();
    const correctedFrom = item.origin === 'USER' ? null : item.origin;
    const r = await BrainItemModel.updateOne(
      { _id: item._id, organizationId: item.organizationId, version: body.version },
      {
        $set: {
          ...(body.title !== undefined && { title: body.title }),
          ...(body.description !== undefined && { description: body.description }),
          ...(body.attributes !== undefined && { attributes: body.attributes }),
          // A member's correction is a member-provided fact; the original origin is kept in the label.
          origin: 'USER',
          verification: 'VERIFIED',
          sourceLabel: correctedFrom ? `Corrected by a team member (was: ${correctedFrom === 'AI_HYPOTHESIS' ? 'AI hypothesis' : correctedFrom === 'RESEARCH' ? 'research finding' : correctedFrom.toLowerCase()})` : item.sourceLabel,
          updatedBy: actor.userId,
          updatedAt: now,
          verifiedBy: actor.userId,
          verifiedAt: now,
        },
        $inc: { version: 1 },
      },
    );
    if (r.matchedCount !== 1) throw Errors.conflict('The item was changed by someone else. Reload and try again.');
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.AI_BRAIN_ITEM_UPDATE, resourceType: 'BrainItem', resourceId: item._id, metadata: { kind: item.kind, correctedFrom } });
    await emitIntelligenceEvent(actor.tenant.organizationId, 'brain.updated', 'The Marketing Brain was updated').catch(() => undefined);
  }

  async verifyItem(req: Request, actor: AiActor, id: string, state: VerificationState, version: number) {
    const item = await this.item(actor, id);
    const r = await BrainItemModel.updateOne({ _id: item._id, organizationId: item.organizationId, version }, { $set: { verification: state, verifiedBy: state === 'UNVERIFIED' ? null : actor.userId, verifiedAt: state === 'UNVERIFIED' ? null : new Date() }, $inc: { version: 1 } });
    if (r.matchedCount !== 1) throw Errors.conflict('The item was changed by someone else. Reload and try again.');
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.AI_BRAIN_VERIFY, resourceType: 'BrainItem', resourceId: item._id, metadata: { kind: item.kind, origin: item.origin, state } });
    await emitIntelligenceEvent(actor.tenant.organizationId, 'brain.updated', 'The Marketing Brain was updated').catch(() => undefined);
  }

  async deleteItem(req: Request, actor: AiActor, id: string) {
    const item = await this.item(actor, id);
    await BrainItemModel.updateOne({ _id: item._id, organizationId: item.organizationId }, { $set: { archivedAt: new Date() }, $inc: { version: 1 } });
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.AI_BRAIN_ITEM_DELETE, resourceType: 'BrainItem', resourceId: item._id, metadata: { kind: item.kind, origin: item.origin } });
    await emitIntelligenceEvent(actor.tenant.organizationId, 'brain.updated', 'The Marketing Brain was updated').catch(() => undefined);
  }

  /** Adds a research finding to the Brain as an UNVERIFIED research fact with its source. */
  async fromResearch(req: Request, actor: AiActor, researchId: string, findingIndex: number, kind: BrainItem['kind']) {
    const report = await ResearchReportModel.findOne({ _id: new Types.ObjectId(researchId), organizationId: actor.tenant.organizationId, ...documentAccess(actor.viewer) }).lean();
    if (!report) throw Errors.notFound('Research report');
    const finding = report.findings[findingIndex];
    if (!finding) throw Errors.validation([{ path: 'body.findingIndex', message: 'No such finding' }]);
    if (finding.kind === 'HYPOTHESIS' && kind === 'COMPETITOR') throw new AppError(409, 'CONFLICT', 'Hypotheses cannot be added as competitors; add the competitor manually once confirmed.');
    const source = report.sources.find((s) => finding.sourceIds.includes(s.id)) ?? null;
    const now = new Date();
    const [item] = await BrainItemModel.create([{ organizationId: actor.tenant.organizationId, kind, title: finding.claim.slice(0, 200), description: finding.detail, attributes: { researchType: report.type, claimKind: finding.kind }, origin: 'RESEARCH', verification: 'UNVERIFIED', sourceLabel: `Research: ${report.topic}${source ? ` (${source.domain})` : report.mode === 'MODEL_KNOWLEDGE' ? ' (model knowledge, not live research)' : ''}`, sourceUrl: source?.url ?? null, sourceId: report._id, updatedBy: actor.userId, updatedAt: now, createdBy: actor.userId }]);
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.AI_BRAIN_ITEM_CREATE, resourceType: 'BrainItem', resourceId: item!._id, metadata: { kind, origin: 'RESEARCH', researchId } });
    await emitIntelligenceEvent(actor.tenant.organizationId, 'brain.updated', 'The Marketing Brain was updated').catch(() => undefined);
    return { id: String(item!._id) };
  }
}
