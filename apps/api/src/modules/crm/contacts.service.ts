import type { Request } from 'express';
import { Types, type ClientSession } from 'mongoose';
import { AUDIT_ACTIONS, normalizeEmail, normalizePhone, personDisplayName } from '@mp/shared';
import type { ContactDto, ContactListItemDto, LeadLinkDto, Paginated } from '@mp/types';
import type { ContactsQuery, CreateContactInput, UpdateContactInput } from '@mp/validators';
import type { AppContext } from '../../app-context';
import { withTransaction } from '../../lib/database';
import { AppError, Errors } from '../../lib/errors';
import type { TenantContext } from '../../middleware/organization-context';
import { CampaignModel } from '../integrations/models/ad-entities.model';
import { LeadModel, type Lead } from '../leads/models/lead.model';
import { assertCanAssign, ownedAccess, ownerForCreate, withAccess, type CrmViewer } from './access';
import { CrmActivityService } from './activity.service';
import { escapeRegex, iso, money, paginated, toCsv } from './dto';
import { CrmIdentityModel, crmIdentityHash } from './models/activity.model';
import { ContactModel, type Contact, type ContactEmail, type ContactPhone } from './models/contact.model';
import { DealModel } from './models/deal.model';
import { MeetingModel, NoteModel, TaskModel } from './models/work.models';
import { assertMembers, assertVisible, RefResolver } from './references';

const isDuplicateKey = (error: unknown) => (error as { code?: number })?.code === 11000;

export function normalizeEmails(input: CreateContactInput['emails']): ContactEmail[] {
  const out: ContactEmail[] = [];
  for (const e of input ?? []) {
    const normalized = normalizeEmail(e.value);
    if (!normalized || out.some((x) => x.normalized === normalized)) continue;
    out.push({ value: e.value.trim(), normalized, label: e.label ?? null, primary: Boolean(e.primary) });
  }
  if (out.length && !out.some((e) => e.primary)) out[0]!.primary = true;
  let seen = false;
  for (const e of out) {
    if (e.primary && seen) e.primary = false;
    if (e.primary) seen = true;
  }
  return out;
}

export function normalizePhones(input: CreateContactInput['phones']): ContactPhone[] {
  const out: ContactPhone[] = [];
  for (const p of input ?? []) {
    const n = normalizePhone(p.value);
    if (n && out.some((x) => x.key === n.key)) continue;
    out.push({ value: p.value.trim(), key: n?.key ?? null, e164: n?.e164 ?? null, label: p.label ?? null, primary: Boolean(p.primary) });
  }
  if (out.length && !out.some((p) => p.primary)) out[0]!.primary = true;
  let seen = false;
  for (const p of out) {
    if (p.primary && seen) p.primary = false;
    if (p.primary) seen = true;
  }
  return out;
}

/** 409 that names the contact already holding an email (when the caller may see it). */
export class ContactExistsError extends AppError {
  constructor(contactId: string | null) {
    super(409, 'CONFLICT', 'A contact with this email address already exists', contactId ? [{ path: 'contactId', message: contactId }] : []);
  }
}

/**
 * Contacts. Emails are unique per organization (hashed identity keys, enforced by a unique
 * index inside transactions); phones and names only produce possible-duplicate hints.
 */
export class ContactService {
  readonly activity = new CrmActivityService();

  constructor(private readonly ctx: AppContext) {}

  /** Claims email identities for a contact; throws ContactExistsError when one is taken. */
  async claimEmails(scope: { organizationId: Types.ObjectId }, contactId: Types.ObjectId, emails: ContactEmail[], session: ClientSession) {
    for (const email of emails) {
      const valueHash = crmIdentityHash(email.normalized);
      const existing = await CrmIdentityModel.findOne({ organizationId: scope.organizationId, kind: 'contact_email', valueHash }).session(session).lean();
      if (existing && !existing.recordId.equals(contactId)) throw new ContactExistsError(String(existing.recordId));
      if (!existing) {
        try {
          await CrmIdentityModel.create([{ organizationId: scope.organizationId, kind: 'contact_email', valueHash, recordId: contactId }], { session });
        } catch (error) {
          if (isDuplicateKey(error)) throw new ContactExistsError(null);
          throw error;
        }
      }
    }
  }

  /** Contact IDs already holding any of these emails (for previews and conflict checks). */
  async findByEmails(scope: { organizationId: Types.ObjectId }, emails: string[]): Promise<Types.ObjectId[]> {
    const hashes = emails.map((e) => normalizeEmail(e)).filter((e): e is string => Boolean(e)).map(crmIdentityHash);
    if (!hashes.length) return [];
    const rows = await CrmIdentityModel.find({ organizationId: scope.organizationId, kind: 'contact_email', valueHash: { $in: hashes } }).lean();
    return rows.map((r) => r.recordId);
  }

  async load(tenant: TenantContext, viewer: CrmViewer, id: string, session?: ClientSession) {
    const query = ContactModel.findOne(withAccess({ _id: new Types.ObjectId(id), organizationId: tenant.organizationId }, ownedAccess(viewer)));
    const contact = await (session ? query.session(session) : query);
    if (!contact) throw Errors.notFound('Contact');
    return contact;
  }

  async create(req: Request, tenant: TenantContext, viewer: CrmViewer, body: CreateContactInput, options: { session?: ClientSession; leadId?: Types.ObjectId; audit?: boolean; trustedLinks?: boolean } = {}): Promise<Types.ObjectId> {
    const ownerId = ownerForCreate(viewer, body.ownerId);
    await assertMembers(tenant, [ownerId], 'body.ownerId');
    // trustedLinks: the caller (lead conversion) already checked the links inside its transaction.
    if (body.companyId && !options.trustedLinks) await assertVisible(tenant, viewer, 'company', body.companyId, 'body.companyId');
    const emails = normalizeEmails(body.emails);
    const phones = normalizePhones(body.phones);
    const displayName = personDisplayName({ firstName: body.firstName, lastName: body.lastName, email: emails[0]?.value });
    const _id = new Types.ObjectId();
    const consent = body.consent ? { marketing: body.consent.marketing, text: body.consent.text ?? null, version: body.consent.version ?? null, method: 'manual', capturedAt: new Date(), sourceLeadId: null } : undefined;
    const run = async (session: ClientSession) => {
      await this.claimEmails(tenant, _id, emails, session);
      await ContactModel.create(
        [
          {
            _id,
            organizationId: tenant.organizationId,
            firstName: body.firstName ?? null,
            lastName: body.lastName ?? null,
            displayName,
            searchName: displayName.toLowerCase(),
            emails,
            phones,
            jobTitle: body.jobTitle ?? null,
            companyId: body.companyId ? new Types.ObjectId(body.companyId) : null,
            ownerId,
            tags: body.tags ?? [],
            customFields: body.customFields ?? {},
            communicationPreferences: { email: body.communicationPreferences?.email ?? null, phone: body.communicationPreferences?.phone ?? null, sms: body.communicationPreferences?.sms ?? null },
            ...(consent && { consent, consentHistory: [consent] }),
            source: { type: options.leadId ? 'LEAD' : 'MANUAL', leadId: options.leadId ?? null, leadSourceType: null, provider: null },
            createdBy: viewer.oid,
            updatedBy: viewer.oid,
          },
        ],
        { session },
      );
      await this.activity.record(tenant, { type: 'CONTACT_CREATED', actorId: viewer.oid, primary: { type: 'contact', id: _id }, links: body.companyId ? [{ type: 'company', id: body.companyId }] : [] }, session);
    };
    if (options.session) await run(options.session);
    else await withTransaction(run);
    if (options.audit !== false) {
      await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.CONTACT_CREATE, resourceType: 'Contact', resourceId: _id, metadata: { emails: emails.length, phones: phones.length, companyLinked: Boolean(body.companyId) } });
    }
    return _id;
  }

  async update(req: Request, tenant: TenantContext, viewer: CrmViewer, id: string, body: UpdateContactInput): Promise<ContactDto> {
    const changed: string[] = [];
    await withTransaction(async (session) => {
      const contact = await this.load(tenant, viewer, id, session);
      if (contact.version !== body.version) throw Errors.conflict('The contact was changed by someone else. Reload and try again.');
      if (contact.status === 'MERGED' || contact.status === 'ANONYMIZED') throw Errors.conflict('Merged or anonymized contacts cannot be edited');
      if (body.ownerId !== undefined && String(body.ownerId) !== String(contact.ownerId)) {
        assertCanAssign(viewer);
        await assertMembers(tenant, [body.ownerId], 'body.ownerId');
        contact.ownerId = body.ownerId ? new Types.ObjectId(body.ownerId) : null;
        changed.push('ownerId');
      }
      if (body.companyId !== undefined && String(body.companyId) !== String(contact.companyId)) {
        if (body.companyId) await assertVisible(tenant, viewer, 'company', body.companyId, 'body.companyId');
        contact.companyId = body.companyId ? new Types.ObjectId(body.companyId) : null;
        changed.push('companyId');
      }
      for (const key of ['firstName', 'lastName', 'jobTitle'] as const) {
        if (body[key] !== undefined && (body[key] ?? null) !== contact[key]) {
          contact[key] = body[key] ?? null;
          changed.push(key);
        }
      }
      if (body.emails) {
        const emails = normalizeEmails(body.emails);
        await CrmIdentityModel.deleteMany({ organizationId: tenant.organizationId, kind: 'contact_email', recordId: contact._id }).session(session);
        await this.claimEmails(tenant, contact._id, emails, session);
        contact.emails = emails;
        changed.push('emails');
      }
      if (body.phones) {
        contact.phones = normalizePhones(body.phones);
        changed.push('phones');
      }
      if (body.tags) {
        contact.tags = body.tags;
        changed.push('tags');
      }
      if (body.customFields) {
        contact.customFields = { ...contact.customFields, ...body.customFields };
        contact.markModified('customFields');
        changed.push('customFields');
      }
      if (body.communicationPreferences) {
        contact.communicationPreferences = { ...contact.toObject().communicationPreferences, ...body.communicationPreferences };
        changed.push('communicationPreferences');
      }
      if (body.consent) {
        const record = { marketing: body.consent.marketing, text: body.consent.text ?? null, version: body.consent.version ?? null, method: 'manual', capturedAt: new Date(), sourceLeadId: null };
        contact.consent = record;
        contact.consentHistory.push(record);
        changed.push('consent');
      }
      if (body.status && body.status !== contact.status) {
        contact.status = body.status;
        contact.archivedAt = body.status === 'ARCHIVED' ? new Date() : null;
        changed.push('status');
      }
      if (!changed.length) return;
      contact.displayName = personDisplayName({ firstName: contact.firstName, lastName: contact.lastName, email: contact.emails[0]?.value });
      contact.searchName = contact.displayName.toLowerCase();
      contact.updatedBy = viewer.oid;
      contact.version += 1;
      await contact.save({ session });
      await this.activity.record(tenant, { type: changed.includes('ownerId') ? 'RECORD_ASSIGNED' : 'CONTACT_UPDATED', actorId: viewer.oid, primary: { type: 'contact', id: contact._id }, data: { fields: changed } }, session);
    });
    if (changed.length) {
      await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.CONTACT_UPDATE, resourceType: 'Contact', resourceId: id, metadata: { fields: changed } });
    }
    return this.detail(tenant, viewer, id);
  }

  private filter(tenant: TenantContext, viewer: CrmViewer, q: Partial<ContactsQuery>) {
    const filter: Record<string, unknown> = { organizationId: tenant.organizationId, status: { $in: q.statuses?.length ? q.statuses : ['ACTIVE', 'INACTIVE'] } };
    if (q.search) {
      const term = q.search.trim().toLowerCase();
      const digits = q.search.replace(/\D/g, '');
      filter.$or = [
        { searchName: { $regex: escapeRegex(term) } },
        { 'emails.normalized': { $regex: escapeRegex(term) } },
        ...(digits.length >= 4 ? [{ 'phones.key': { $regex: escapeRegex(digits) } }] : []),
      ];
    }
    if (q.owners?.length) {
      const ids = q.owners.filter((o) => o !== 'unassigned' && o !== 'me').map((o) => new Types.ObjectId(o));
      if (q.owners.includes('me')) ids.push(viewer.oid);
      filter.ownerId = { $in: [...ids, ...(q.owners.includes('unassigned') ? [null] : [])] };
    }
    if (q.companyId) filter.companyId = new Types.ObjectId(q.companyId);
    if (q.tag) filter.tags = q.tag;
    return withAccess(filter, ownedAccess(viewer));
  }

  async list(tenant: TenantContext, viewer: CrmViewer, q: ContactsQuery): Promise<Paginated<ContactListItemDto>> {
    const filter = this.filter(tenant, viewer, q);
    const sortField = { name: 'searchName', createdAt: 'createdAt', updatedAt: 'updatedAt', lastActivityAt: 'lastActivityAt' }[q.sort];
    const dir = q.order === 'asc' ? 1 : -1;
    const [rows, total] = await Promise.all([
      ContactModel.find(filter).sort({ [sortField]: dir, _id: dir }).skip((q.page - 1) * q.limit).limit(q.limit).lean<Contact[]>(),
      ContactModel.countDocuments(filter),
    ]);
    const refs = await new RefResolver(tenant, viewer).load({ users: rows.map((r) => r.ownerId), companies: rows.map((r) => r.companyId) });
    return paginated(
      rows.map((c) => ({
        id: String(c._id),
        displayName: c.displayName,
        email: c.emails.find((e) => e.primary)?.value ?? null,
        phone: c.phones.find((p) => p.primary)?.value ?? null,
        jobTitle: c.jobTitle,
        company: refs.company(c.companyId),
        owner: refs.user(c.ownerId),
        status: c.status,
        tags: c.tags,
        lastActivityAt: c.lastActivityAt.toISOString(),
        createdAt: c.createdAt.toISOString(),
      })),
      q.page,
      q.limit,
      total,
    );
  }

  async detail(tenant: TenantContext, viewer: CrmViewer, id: string): Promise<ContactDto> {
    const c = (await this.load(tenant, viewer, id)).toObject() as Contact;
    const org = tenant.organizationId;
    const [leads, visibleLeads, deals, dupes] = await Promise.all([
      c.leadIds.length ? LeadModel.find({ organizationId: org, _id: { $in: c.leadIds } }).lean<Lead[]>() : [],
      c.leadIds.length ? LeadModel.find(withAccess({ organizationId: org, _id: { $in: c.leadIds } }, ownedAccess(viewer)), { _id: 1 }).lean() : [],
      DealModel.find(withAccess({ organizationId: org, $or: [{ primaryContactId: c._id }, { contactIds: c._id }], archivedAt: null }, ownedAccess(viewer)), { title: 1, status: 1, amountMinor: 1, currency: 1 }).sort({ updatedAt: -1 }).limit(50).lean(),
      this.possibleDuplicates(tenant, viewer, c),
    ]);
    const refs = await new RefResolver(tenant, viewer).load({ users: [c.ownerId, c.createdBy, ...c.sharedWith], companies: [c.companyId], contacts: [c.mergedIntoId] });
    return {
      id: String(c._id),
      firstName: c.firstName,
      lastName: c.lastName,
      displayName: c.displayName,
      emails: c.emails.map((e) => ({ value: e.value, label: e.label, primary: e.primary })),
      phones: c.phones.map((p) => ({ value: p.value, e164: p.e164, label: p.label, primary: p.primary })),
      jobTitle: c.jobTitle,
      company: refs.company(c.companyId),
      owner: refs.user(c.ownerId),
      sharedWith: c.sharedWith.map((u) => refs.user(u)!).filter(Boolean),
      status: c.status,
      tags: c.tags,
      customFields: c.customFields ?? {},
      communicationPreferences: c.communicationPreferences,
      consent: { marketing: c.consent.marketing, text: c.consent.text, method: c.consent.method, capturedAt: iso(c.consent.capturedAt), fromLead: Boolean(c.consent.sourceLeadId) },
      consentHistory: c.consentHistory.map((h) => ({ marketing: h.marketing, method: h.method, capturedAt: iso(h.capturedAt), fromLead: Boolean(h.sourceLeadId) })),
      leads: await leadLinks(org, leads, new Set(visibleLeads.map((l) => String(l._id)))),
      deals: deals.map((d) => ({ id: String(d._id), title: d.title, status: d.status, amount: money(d.amountMinor, d.currency) })),
      source: { type: c.source.type, leadId: c.source.leadId ? String(c.source.leadId) : null, leadSourceType: c.source.leadSourceType },
      mergedInto: refs.contact(c.mergedIntoId),
      lastActivityAt: c.lastActivityAt.toISOString(),
      anonymizedAt: iso(c.anonymizedAt),
      createdBy: refs.user(c.createdBy),
      createdAt: c.createdAt.toISOString(),
      updatedAt: c.updatedAt.toISOString(),
      version: c.version,
      possibleDuplicates: dupes,
    };
  }

  /** Same phone or same name (visible contacts only). Never merged automatically. */
  private async possibleDuplicates(tenant: TenantContext, viewer: CrmViewer, c: Contact) {
    const keys = c.phones.map((p) => p.key).filter(Boolean);
    if (c.status === 'MERGED' || c.status === 'ANONYMIZED') return [];
    const rows = await ContactModel.find(
      withAccess(
        { organizationId: tenant.organizationId, _id: { $ne: c._id }, status: { $in: ['ACTIVE', 'INACTIVE', 'ARCHIVED'] }, $or: [...(keys.length ? [{ 'phones.key': { $in: keys } }] : []), { searchName: c.searchName }] },
        ownedAccess(viewer),
      ),
      { displayName: 1, phones: 1, searchName: 1 },
    )
      .limit(5)
      .lean<Contact[]>();
    return rows.map((r) => ({ id: String(r._id), displayName: r.displayName, reason: r.phones.some((p) => p.key && keys.includes(p.key)) ? 'Same phone number' : 'Same name' }));
  }

  /**
   * Merges `sourceId` into `targetId`: emails, phones, leads, tags, consent history and
   * sharing move to the target; deals, tasks, meetings, notes and lead conversions are
   * re-pointed; the source becomes a MERGED tombstone. Nothing on the target is overwritten.
   */
  async merge(req: Request, tenant: TenantContext, viewer: CrmViewer, targetId: string, body: { sourceId: string; version: number }): Promise<ContactDto> {
    if (targetId === body.sourceId) throw Errors.validation([{ path: 'body.sourceId', message: 'A contact cannot be merged into itself' }]);
    await withTransaction(async (session) => {
      const target = await this.load(tenant, viewer, targetId, session);
      const source = await this.load(tenant, viewer, body.sourceId, session);
      if (target.version !== body.version) throw Errors.conflict('The contact was changed by someone else. Reload and try again.');
      for (const c of [target, source]) if (['MERGED', 'ANONYMIZED'].includes(c.status)) throw Errors.conflict('Merged or anonymized contacts cannot be merged');
      const s = source.toObject() as Contact;
      const org = tenant.organizationId;
      for (const e of s.emails) if (!target.emails.some((x) => x.normalized === e.normalized)) target.emails.push({ ...e, primary: false });
      for (const p of s.phones) if (!target.phones.some((x) => x.key && x.key === p.key)) target.phones.push({ ...p, primary: false });
      for (const key of ['firstName', 'lastName', 'jobTitle'] as const) if (!target[key] && s[key]) target[key] = s[key];
      if (!target.companyId && s.companyId) target.companyId = s.companyId;
      target.leadIds = [...new Set([...target.leadIds, ...s.leadIds].map(String))].map((x) => new Types.ObjectId(x));
      target.tags = [...new Set([...target.tags, ...s.tags])];
      target.sharedWith = [...new Set([...target.sharedWith, ...s.sharedWith].map(String))].map((x) => new Types.ObjectId(x));
      for (const [k, v] of Object.entries(s.customFields ?? {})) if (!(k in (target.customFields ?? {}))) target.customFields = { ...target.customFields, [k]: v };
      target.markModified('customFields');
      target.consentHistory.push(...s.consentHistory);
      if (s.consent.capturedAt && (!target.consent.capturedAt || s.consent.capturedAt > target.consent.capturedAt) && s.consent.marketing !== 'UNKNOWN') target.consent = s.consent;
      target.version += 1;
      target.updatedBy = viewer.oid;
      await target.save({ session });

      source.status = 'MERGED';
      source.mergedIntoId = target._id;
      source.version += 1;
      await source.save({ session });

      await CrmIdentityModel.updateMany({ organizationId: org, recordId: source._id }, { $set: { recordId: target._id } }).session(session);
      await DealModel.updateMany({ organizationId: org, primaryContactId: source._id }, { $set: { primaryContactId: target._id } }).session(session);
      await DealModel.updateMany({ organizationId: org, contactIds: source._id }, { $addToSet: { contactIds: target._id } }).session(session);
      await DealModel.updateMany({ organizationId: org, contactIds: source._id }, { $pull: { contactIds: source._id } }).session(session);
      await TaskModel.updateMany({ organizationId: org, contactId: source._id }, { $set: { contactId: target._id } }).session(session);
      await MeetingModel.updateMany({ organizationId: org, contactIds: source._id }, { $addToSet: { contactIds: target._id } }).session(session);
      await MeetingModel.updateMany({ organizationId: org, contactIds: source._id }, { $pull: { contactIds: source._id } }).session(session);
      await NoteModel.updateMany({ organizationId: org, links: { $elemMatch: { type: 'contact', id: source._id } } }, { $set: { 'links.$[l].id': target._id } }, { arrayFilters: [{ 'l.type': 'contact', 'l.id': source._id }], session });
      await LeadModel.updateMany({ organizationId: org, 'conversion.contactId': source._id }, { $set: { 'conversion.contactId': target._id } }).session(session);
      await this.activity.record(tenant, { type: 'CONTACTS_MERGED', actorId: viewer.oid, primary: { type: 'contact', id: target._id }, links: [{ type: 'contact', id: source._id }] }, session);
    });
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.CONTACT_MERGE, resourceType: 'Contact', resourceId: targetId, metadata: { mergedId: body.sourceId } });
    return this.detail(tenant, viewer, targetId);
  }

  async export(req: Request, tenant: TenantContext, viewer: CrmViewer, q: Partial<ContactsQuery>) {
    const rows = await ContactModel.find(this.filter(tenant, viewer, q)).sort({ searchName: 1 }).limit(10_000).lean<Contact[]>();
    const refs = await new RefResolver(tenant, viewer).load({ users: rows.map((r) => r.ownerId), companies: rows.map((r) => r.companyId) });
    const csv = toCsv(
      ['Contact ID', 'Name', 'Email', 'Phone', 'Job title', 'Company', 'Owner', 'Status', 'Marketing consent', 'Tags', 'Source', 'Created', 'Last activity'],
      rows.map((c) => [String(c._id), c.displayName, c.emails.find((e) => e.primary)?.value, c.phones.find((p) => p.primary)?.value, c.jobTitle, refs.company(c.companyId)?.name, refs.user(c.ownerId)?.name, c.status, c.consent.marketing, c.tags.join('; '), c.source.type, c.createdAt.toISOString(), c.lastActivityAt.toISOString()]),
    );
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.CRM_EXPORT, resourceType: 'Contact', metadata: { type: 'contacts', rows: rows.length, search: q.search ? '[search]' : undefined } });
    return { filename: `contacts_${new Date().toISOString().slice(0, 10)}.csv`, csv };
  }
}

/** Lead summaries with their attribution (shared by contacts and deals). */
export async function leadLinks(org: Types.ObjectId, leads: Lead[], visible: Set<string>): Promise<LeadLinkDto[]> {
  const campaignIds = [...new Set(leads.map((l) => l.attribution.campaignId).filter(Boolean).map(String))];
  const campaigns = campaignIds.length ? await CampaignModel.find({ organizationId: org, _id: { $in: campaignIds } }, { name: 1 }).lean() : [];
  const name = new Map(campaigns.map((c) => [String(c._id), c.name]));
  return leads.map((l) => {
    const accessible = visible.has(String(l._id));
    return {
      id: String(l._id),
      name: accessible ? (l.contact.fullName ?? l.contact.email ?? null) : null,
      sourceType: l.source.type,
      provider: l.source.provider,
      receivedAt: l.receivedAt.toISOString(),
      attribution: {
        status: l.attribution.status,
        confidence: l.attribution.confidence,
        channel: l.attribution.channel,
        campaign: l.attribution.campaignId ? { id: String(l.attribution.campaignId), name: name.get(String(l.attribution.campaignId)) ?? 'Campaign' } : null,
      },
      accessible,
    };
  });
}
