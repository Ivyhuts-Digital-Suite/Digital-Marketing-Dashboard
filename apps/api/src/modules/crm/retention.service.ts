import type { Request } from 'express';
import { Types, type ClientSession } from 'mongoose';
import { AUDIT_ACTIONS } from '@mp/shared';
import type { RetentionDto } from '@mp/types';
import type { AppContext } from '../../app-context';
import { withTransaction } from '../../lib/database';
import { Errors } from '../../lib/errors';
import type { TenantScope } from '../../lib/mongoose/tenant-repository';
import type { TenantContext } from '../../middleware/organization-context';
import { ownedAccess, withAccess, type CrmViewer } from './access';
import { CrmActivityService } from './activity.service';
import { CrmIdentityModel, CrmSettingsModel, type CrmSettings } from './models/activity.model';
import { ContactModel, type Contact } from './models/contact.model';
import { DealModel } from './models/deal.model';
import { NoteModel } from './models/work.models';

const MONTH_MS = 30 * 86_400_000;
const BATCH = 500;

/**
 * CRM retention. Three different operations, never confused:
 * - archive: hides an inactive contact from default views; fully reversible.
 * - anonymize: irreversibly removes the contact's personal data but keeps the record, its deals
 *   and its activity, so revenue history stays correct.
 * - delete: not offered for contacts with deals; deals and financial history are never deleted.
 * Contacts on open deals are never archived or anonymized automatically.
 */
export class CrmRetentionService {
  private readonly activity = new CrmActivityService();

  constructor(private readonly ctx: AppContext) {}

  private async settings(scope: TenantScope) {
    return CrmSettingsModel.findOneAndUpdate({ organizationId: scope.organizationId }, { $setOnInsert: { organizationId: scope.organizationId } }, { upsert: true, returnDocument: 'after' }).lean<CrmSettings>();
  }

  /** Contacts referenced by open deals (protected from automatic retention). */
  private async protectedContacts(scope: TenantScope, ids: Types.ObjectId[]): Promise<Set<string>> {
    if (!ids.length) return new Set();
    const deals = await DealModel.find({ organizationId: scope.organizationId, status: 'OPEN', archivedAt: null, $or: [{ contactIds: { $in: ids } }, { primaryContactId: { $in: ids } }] }, { contactIds: 1, primaryContactId: 1 }).lean();
    return new Set(deals.flatMap((d) => [...d.contactIds, ...(d.primaryContactId ? [d.primaryContactId] : [])]).map(String));
  }

  private candidates(scope: TenantScope, policy: CrmSettings['retention'], now: Date) {
    return {
      archive: policy.inactiveMonths ? { organizationId: scope.organizationId, status: { $in: ['ACTIVE', 'INACTIVE'] }, lastActivityAt: { $lt: new Date(now.getTime() - policy.inactiveMonths * MONTH_MS) } } : null,
      anonymize: policy.anonymizeAfterMonths ? { organizationId: scope.organizationId, status: 'ARCHIVED', anonymizedAt: null, archivedAt: { $lt: new Date(now.getTime() - policy.anonymizeAfterMonths * MONTH_MS) } } : null,
    };
  }

  async get(scope: TenantScope): Promise<RetentionDto> {
    const s = await this.settings(scope);
    const c = this.candidates(scope, s.retention, new Date());
    const [toArchive, toAnonymize] = await Promise.all([c.archive ? ContactModel.countDocuments(c.archive as never) : 0, c.anonymize ? ContactModel.countDocuments(c.anonymize as never) : 0]);
    return {
      policy: { inactiveMonths: s.retention?.inactiveMonths ?? null, anonymizeAfterMonths: s.retention?.anonymizeAfterMonths ?? null },
      lastRunAt: s.lastRetentionRunAt?.toISOString() ?? null,
      lastResult: s.lastRetentionResult,
      // Upper bounds: contacts on open deals are skipped when the policy runs.
      preview: { toArchive, toAnonymize },
    };
  }

  async update(req: Request, scope: TenantScope, actorId: Types.ObjectId, policy: { inactiveMonths: number | null; anonymizeAfterMonths: number | null }) {
    await CrmSettingsModel.updateOne({ organizationId: scope.organizationId }, { $set: { retention: policy, updatedBy: actorId } }, { upsert: true });
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.CRM_RETENTION_UPDATE, resourceType: 'CrmSettings', metadata: policy });
    return this.get(scope);
  }

  /** Removes personal data from one contact (inside the caller's transaction). */
  private async anonymizeOne(scope: TenantScope, contact: Contact, actorId: Types.ObjectId | null, session: ClientSession) {
    const now = new Date();
    await ContactModel.updateOne(
      { _id: contact._id, organizationId: scope.organizationId },
      {
        $set: {
          firstName: null,
          lastName: null,
          displayName: 'Anonymized contact',
          searchName: '',
          emails: [],
          phones: [],
          jobTitle: null,
          tags: [],
          customFields: {},
          communicationPreferences: { email: null, phone: null, sms: null },
          // Consent statements are kept as evidence of what was agreed, without who agreed.
          status: 'ANONYMIZED',
          anonymizedAt: now,
          archivedAt: contact.archivedAt ?? now,
          updatedBy: actorId,
        },
        $inc: { version: 1 },
      },
    ).session(session);
    await CrmIdentityModel.deleteMany({ organizationId: scope.organizationId, recordId: contact._id }).session(session);
    // Notes about only this person are removed; notes shared with other records stay.
    await NoteModel.deleteMany({ organizationId: scope.organizationId, links: { $size: 1 }, 'links.type': 'contact', 'links.id': contact._id }).session(session);
    await this.activity.record(scope, { type: 'CONTACT_ANONYMIZED', actorId, primary: { type: 'contact', id: contact._id } }, session);
  }

  /**
   * Applies the policy to one organization. Idempotent and batched; safe to re-run.
   */
  async run(scope: TenantScope, options: { now?: Date; req?: Request } = {}): Promise<{ archived: number; anonymized: number }> {
    const now = options.now ?? new Date();
    const s = await this.settings(scope);
    const c = this.candidates(scope, s.retention, now);
    let archived = 0;
    let anonymized = 0;
    if (c.archive) {
      for (;;) {
        const batch = await ContactModel.find(c.archive as never, { _id: 1 }).limit(BATCH).lean<Contact[]>();
        const protectedIds = await this.protectedContacts(scope, batch.map((b) => b._id));
        const ids = batch.filter((b) => !protectedIds.has(String(b._id))).map((b) => b._id);
        if (ids.length) {
          const r = await ContactModel.updateMany({ ...(c.archive as object), _id: { $in: ids } } as never, { $set: { status: 'ARCHIVED', archivedAt: now }, $inc: { version: 1 } });
          archived += r.modifiedCount;
        }
        if (batch.length < BATCH || !ids.length) break;
      }
    }
    if (c.anonymize) {
      for (;;) {
        const batch = await ContactModel.find(c.anonymize as never).limit(BATCH).lean<Contact[]>();
        const protectedIds = await this.protectedContacts(scope, batch.map((b) => b._id));
        const eligible = batch.filter((b) => !protectedIds.has(String(b._id)));
        for (const contact of eligible) {
          await withTransaction((session) => this.anonymizeOne(scope, contact, null, session));
          anonymized += 1;
        }
        if (batch.length < BATCH || !eligible.length) break;
      }
    }
    const result = { archived, anonymized };
    await CrmSettingsModel.updateOne({ organizationId: scope.organizationId }, { $set: { lastRetentionRunAt: now, lastRetentionResult: result } });
    if (options.req) await this.ctx.audit.recordFromRequest(options.req, { action: AUDIT_ACTIONS.CRM_RETENTION_RUN, resourceType: 'CrmSettings', metadata: result });
    else if (archived || anonymized) await this.ctx.audit.record({ organizationId: scope.organizationId, actorType: 'system', action: AUDIT_ACTIONS.CRM_RETENTION_RUN, resourceType: 'CrmSettings', metadata: result });
    return result;
  }

  /** Scheduled job: every organization with a retention policy. */
  async runAll(now = new Date()) {
    const orgs = await CrmSettingsModel.find({ $or: [{ 'retention.inactiveMonths': { $ne: null } }, { 'retention.anonymizeAfterMonths': { $ne: null } }] }, { organizationId: 1 })
      .setOptions({ skipTenantGuard: true })
      .lean();
    let archived = 0;
    let anonymized = 0;
    for (const o of orgs) {
      const r = await this.run({ organizationId: o.organizationId }, { now });
      archived += r.archived;
      anonymized += r.anonymized;
    }
    return { organizations: orgs.length, archived, anonymized };
  }

  /**
   * Erasure request for one contact: anonymizes immediately. Refused while the contact is on an
   * open deal (close or unlink it first). Linked leads can be erased in the same request.
   */
  async anonymizeContact(req: Request, tenant: TenantContext, viewer: CrmViewer, id: string, eraseLead: (leadId: string) => Promise<void>, options: { eraseLeads: boolean }) {
    const contact = await ContactModel.findOne(withAccess({ _id: new Types.ObjectId(id), organizationId: tenant.organizationId }, ownedAccess(viewer))).lean<Contact>();
    if (!contact) throw Errors.notFound('Contact');
    if (contact.status === 'ANONYMIZED') return { anonymized: false, leadsErased: 0 };
    if (contact.status === 'MERGED') throw Errors.conflict('Merged contacts are anonymized through the contact they were merged into');
    if ((await this.protectedContacts(tenant, [contact._id])).size) throw Errors.conflict('This contact is on an open deal. Close the deal or remove the contact from it first.');
    await withTransaction((session) => this.anonymizeOne(tenant, contact, viewer.oid, session));
    let leadsErased = 0;
    if (options.eraseLeads) {
      for (const leadId of contact.leadIds) {
        await eraseLead(String(leadId));
        leadsErased += 1;
      }
    }
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.CONTACT_ANONYMIZE, resourceType: 'Contact', resourceId: id, metadata: { leadsErased } }, { critical: true });
    return { anonymized: true, leadsErased };
  }
}
