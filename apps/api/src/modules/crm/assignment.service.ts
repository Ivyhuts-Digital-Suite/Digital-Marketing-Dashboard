import type { Request } from 'express';
import { Types } from 'mongoose';
import { AUDIT_ACTIONS } from '@mp/shared';
import type { AppContext } from '../../app-context';
import { Errors } from '../../lib/errors';
import type { TenantContext } from '../../middleware/organization-context';
import { LeadModel } from '../leads/models/lead.model';
import { assertCanAssign, ownedAccess, withAccess, type CrmViewer } from './access';
import { CrmActivityService } from './activity.service';
import { CompanyModel } from './models/company.model';
import { ContactModel } from './models/contact.model';
import { DealModel } from './models/deal.model';
import { assertMembers } from './references';

const MODELS = { contact: ContactModel, company: CompanyModel, deal: DealModel, lead: LeadModel } as const;
export type AssignableType = keyof typeof MODELS;

/** Owner and sharing changes for leads, contacts, companies and deals (`crm:assign`). */
export class AssignmentService {
  private readonly activity = new CrmActivityService();

  constructor(private readonly ctx: AppContext) {}

  async assign(req: Request, tenant: TenantContext, viewer: CrmViewer, type: AssignableType, id: string, body: { ownerId?: string | null | undefined; sharedWith?: string[] | undefined; version: number }) {
    assertCanAssign(viewer);
    const model = MODELS[type] as unknown as typeof ContactModel;
    const record = await model.findOne(withAccess({ _id: new Types.ObjectId(id), organizationId: tenant.organizationId }, ownedAccess(viewer)) as never, { ownerId: 1, sharedWith: 1, version: 1 }).lean<{ _id: Types.ObjectId; ownerId: Types.ObjectId | null; sharedWith?: Types.ObjectId[]; version: number }>();
    if (!record) throw Errors.notFound(type[0]!.toUpperCase() + type.slice(1));
    const set: Record<string, unknown> = {};
    if (body.ownerId !== undefined) {
      await assertMembers(tenant, [body.ownerId], 'body.ownerId');
      set.ownerId = body.ownerId ? new Types.ObjectId(body.ownerId) : null;
    }
    if (body.sharedWith) {
      const ids = [...new Set(body.sharedWith)];
      await assertMembers(tenant, ids, 'body.sharedWith');
      set.sharedWith = ids.map((u) => new Types.ObjectId(u));
    }
    if (!Object.keys(set).length) throw Errors.validation([{ path: 'body', message: 'Provide an owner or a sharing list' }]);
    const result = await model.updateOne({ _id: record._id, organizationId: tenant.organizationId, version: body.version } as never, { $set: set, $inc: { version: 1 } });
    if (result.matchedCount !== 1) throw Errors.conflict('The record was changed by someone else. Reload and try again.');
    const from = record.ownerId ? String(record.ownerId) : null;
    const to = body.ownerId !== undefined ? body.ownerId : from;
    await this.activity.record(tenant, { type: 'RECORD_ASSIGNED', actorId: viewer.oid, primary: { type, id: record._id }, data: { ownerChanged: from !== to, sharedCount: body.sharedWith?.length ?? record.sharedWith?.length ?? 0 } });
    // Member IDs only — never names or emails.
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.RECORD_ASSIGN, resourceType: type === 'lead' ? 'Lead' : type === 'contact' ? 'Contact' : type === 'company' ? 'Company' : 'Deal', resourceId: id, metadata: { from, to, sharedWith: body.sharedWith?.length ?? null } });
    return { ownerId: to, sharedWith: body.sharedWith ?? (record.sharedWith ?? []).map(String) };
  }
}
