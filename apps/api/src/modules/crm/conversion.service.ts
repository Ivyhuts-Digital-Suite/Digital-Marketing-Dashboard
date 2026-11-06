import type { Request } from 'express';
import { Types, type ClientSession } from 'mongoose';
import { AUDIT_ACTIONS, companyDomainFromEmail, normalizeCompanyName, normalizeDomain } from '@mp/shared';
import type { ConversionPreviewDto, ConversionResultDto } from '@mp/types';
import type { LeadConversionInput } from '@mp/validators';
import type { AppContext } from '../../app-context';
import { withTransaction } from '../../lib/database';
import { AppError, Errors } from '../../lib/errors';
import type { TenantContext } from '../../middleware/organization-context';
import { LeadModel, type Lead } from '../leads/models/lead.model';
import { ownedAccess, withAccess, type CrmViewer } from './access';
import { CompanyService } from './companies.service';
import { ContactExistsError, ContactService, normalizeEmails, normalizePhones } from './contacts.service';
import { DealService } from './deals.service';
import { CompanyModel, type Company } from './models/company.model';
import { ContactModel, type Contact } from './models/contact.model';
import { PipelineModel, type Pipeline } from './models/pipeline.model';
import { assertVisible, RefResolver } from './references';

/**
 * Lead → contact conversion. Runs in one transaction and is idempotent: a converted lead keeps
 * a `conversion` pointer, and converting it again returns the existing result. The lead record,
 * its attribution, consent and ingestion history are never modified beyond status + pointer.
 */
export class LeadConversionService {
  readonly contacts: ContactService;
  readonly companies: CompanyService;
  readonly deals: DealService;

  constructor(private readonly ctx: AppContext) {
    this.contacts = new ContactService(ctx);
    this.companies = new CompanyService(ctx);
    this.deals = new DealService(ctx);
  }

  private async loadLead(tenant: TenantContext, viewer: CrmViewer, leadId: string, session?: ClientSession) {
    const query = LeadModel.findOne(withAccess({ _id: new Types.ObjectId(leadId), organizationId: tenant.organizationId }, ownedAccess(viewer)));
    const lead = await (session ? query.session(session).lean<Lead>() : query.lean<Lead>());
    if (!lead) throw Errors.notFound('Lead');
    return lead;
  }

  private async existing(tenant: TenantContext, viewer: CrmViewer, lead: Lead) {
    if (!lead.conversion?.contactId) return null;
    const refs = await new RefResolver(tenant, viewer).load({ contacts: [lead.conversion.contactId], companies: [lead.conversion.companyId], deals: [lead.conversion.dealId] });
    return {
      contact: refs.contact(lead.conversion.contactId) ?? { id: String(lead.conversion.contactId), name: null, accessible: false },
      company: refs.company(lead.conversion.companyId),
      deal: refs.deal(lead.conversion.dealId),
    };
  }

  async preview(tenant: TenantContext, viewer: CrmViewer, leadId: string): Promise<ConversionPreviewDto> {
    const lead = await this.loadLead(tenant, viewer, leadId);
    const org = tenant.organizationId;
    const c = lead.contact;
    const emailMatches = c.email ? await this.contacts.findByEmails(tenant, [c.email]) : [];
    const phoneMatches = c.phoneKey ? await ContactModel.find({ organizationId: org, 'phones.key': c.phoneKey, status: { $nin: ['MERGED', 'ANONYMIZED'] } }, { _id: 1 }).limit(5).lean() : [];
    const ids = [...new Set([...emailMatches.map(String), ...phoneMatches.map((p) => String(p._id))])];
    const [candidates, visible] = await Promise.all([
      ids.length ? ContactModel.find({ organizationId: org, _id: { $in: ids } }, { displayName: 1, emails: 1 }).lean<Contact[]>() : [],
      ids.length ? ContactModel.find(withAccess({ organizationId: org, _id: { $in: ids } }, ownedAccess(viewer)), { _id: 1 }).lean() : [],
    ]);
    const visibleSet = new Set(visible.map((v) => String(v._id)));
    const domain = companyDomainFromEmail(c.email);
    const companyName = c.company?.trim() || null;
    const companyOr: Record<string, unknown>[] = [];
    if (domain) companyOr.push({ domain });
    if (companyName) companyOr.push({ normalizedName: normalizeCompanyName(companyName) });
    const companies = companyOr.length ? await CompanyModel.find({ organizationId: org, status: 'ACTIVE', $or: companyOr }, { name: 1, domain: 1, normalizedName: 1 }).limit(5).lean<Company[]>() : [];
    const pipeline = await PipelineModel.findOne({ organizationId: org, isDefault: true }).lean<Pipeline>();
    return {
      lead: { id: String(lead._id), name: c.fullName, email: c.email, phone: c.phone, company: c.company, converted: Boolean(lead.conversion?.contactId) },
      existingConversion: await this.existing(tenant, viewer, lead),
      // Hidden matches are reported without personal data, so a rep knows to ask a manager.
      contactMatches: candidates.map((m) => {
        const accessible = visibleSet.has(String(m._id));
        const reason = emailMatches.some((e) => e.equals(m._id)) ? 'Same email address' : 'Same phone number';
        return { id: String(m._id), displayName: accessible ? m.displayName : 'Restricted contact', email: accessible ? (m.emails[0]?.value ?? null) : null, reason, accessible };
      }),
      companyMatches: companies.map((co) => ({ id: String(co._id), name: co.name, domain: co.domain, reason: domain && co.domain === domain ? 'Same email domain' : 'Same company name' })),
      suggestedCompany: { name: companyName, domain },
      defaultPipeline: pipeline ? { id: String(pipeline._id), name: pipeline.name, stages: [...pipeline.stages].sort((a, b) => a.order - b.order).filter((s) => s.category === 'OPEN' && !s.archived).map((s) => ({ id: String(s._id), name: s.name })) } : null,
    };
  }

  async convert(req: Request, tenant: TenantContext, viewer: CrmViewer, leadId: string, body: LeadConversionInput): Promise<ConversionResultDto> {
    const first = await this.loadLead(tenant, viewer, leadId);
    if (first.conversion?.contactId) return { ...(await this.existing(tenant, viewer, first))!, alreadyConverted: true };
    if (first.erasedAt) throw Errors.conflict('Erased leads cannot be converted');
    if (first.duplicate.status === 'MERGED') throw Errors.conflict('This lead was merged into another lead; convert that lead instead');
    if (body.contact.mode === 'existing') await assertVisible(tenant, viewer, 'contact', body.contact.contactId, 'body.contact.contactId');
    if (body.company.mode === 'existing') await assertVisible(tenant, viewer, 'company', body.company.companyId, 'body.company.companyId');
    const ownerId = body.ownerId ?? (first.ownerId ? String(first.ownerId) : viewer.userId);
    if (!viewer.canAssign && ownerId !== viewer.userId && !(first.ownerId && first.ownerId.equals(viewer.oid))) throw Errors.forbidden('Converting a lead for another owner requires the assign permission');
    const convertViewer: CrmViewer = { ...viewer, canAssign: viewer.canAssign || ownerId === viewer.userId };

    let result: { contactId: Types.ObjectId; companyId: Types.ObjectId | null; dealId: Types.ObjectId | null; createdContact: boolean; createdCompany: boolean; already: boolean } | null = null;
    await withTransaction(async (session) => {
      const lead = await this.loadLead(tenant, viewer, leadId, session);
      if (lead.conversion?.contactId) {
        result = { contactId: lead.conversion.contactId, companyId: lead.conversion.companyId, dealId: lead.conversion.dealId, createdContact: false, createdCompany: false, already: true };
        return;
      }
      const c = lead.contact;
      const now = new Date();
      const leadConsent = { marketing: lead.consent.marketing, text: lead.consent.text, version: lead.consent.version, method: `lead:${lead.consent.method}`, capturedAt: lead.consent.capturedAt ?? lead.receivedAt, sourceLeadId: lead._id };

      // Company
      let companyId: Types.ObjectId | null = null;
      let createdCompany = false;
      if (body.company.mode === 'existing') companyId = new Types.ObjectId(body.company.companyId);
      if (body.company.mode === 'new') {
        const domain = normalizeDomain(body.company.domain ?? body.company.website ?? null);
        const taken = domain ? await CompanyModel.findOne({ organizationId: tenant.organizationId, domain }).session(session).lean() : null;
        if (taken) throw new AppError(409, 'CONFLICT', 'A company with this domain already exists. Choose it instead of creating a new one.', [{ path: 'body.company.companyId', message: String(taken._id) }]);
        companyId = await this.companies.create(req, tenant, convertViewer, { name: body.company.name, ...(domain && { domain }), ...(body.company.website && { website: body.company.website }), ownerId }, { session, leadId: lead._id, audit: false });
        createdCompany = true;
      }

      // Contact
      let contactId: Types.ObjectId;
      let createdContact = false;
      if (body.contact.mode === 'new') {
        try {
          contactId = await this.contacts.create(
            req,
            tenant,
            convertViewer,
            {
              firstName: c.firstName ?? (c.lastName ? undefined : (c.fullName ?? undefined)),
              lastName: c.lastName ?? undefined,
              emails: c.email ? [{ value: c.email.toLowerCase(), primary: true }] : [],
              phones: c.phone ? [{ value: c.phone, primary: true }] : [],
              jobTitle: c.jobTitle,
              companyId: companyId ? String(companyId) : null,
              ownerId,
              communicationPreferences: lead.communicationPreferences,
            },
            { session, leadId: lead._id, audit: false, trustedLinks: true },
          );
        } catch (error) {
          if (error instanceof ContactExistsError) throw new AppError(409, 'CONFLICT', 'A contact with this email already exists. Link the lead to that contact instead.', error.details);
          throw error;
        }
        await ContactModel.updateOne(
          { _id: contactId, organizationId: tenant.organizationId },
          { $set: { consent: leadConsent, consentHistory: [leadConsent], leadIds: [lead._id], 'source.leadSourceType': lead.source.type, 'source.provider': lead.source.provider ?? null } },
        ).session(session);
        createdContact = true;
      } else {
        // Existing contact: add what is new, never overwrite what the contact already has.
        const contact = await ContactModel.findOne({ _id: new Types.ObjectId(body.contact.contactId), organizationId: tenant.organizationId }).session(session);
        if (!contact) throw Errors.notFound('Contact');
        if (contact.status === 'MERGED' || contact.status === 'ANONYMIZED') throw Errors.conflict('Merged or anonymized contacts cannot receive conversions');
        contactId = contact._id;
        const newEmails = normalizeEmails(c.email ? [{ value: c.email.toLowerCase() }] : []).filter((e) => !contact.emails.some((x) => x.normalized === e.normalized));
        if (newEmails.length) {
          try {
            await this.contacts.claimEmails(tenant, contact._id, newEmails, session);
          } catch (error) {
            if (error instanceof ContactExistsError) throw Errors.conflict('The lead’s email belongs to a different contact. Link the lead to that contact instead.');
            throw error;
          }
          contact.emails.push(...newEmails.map((e) => ({ ...e, primary: contact.emails.length === 0 })));
        }
        const newPhones = normalizePhones(c.phone ? [{ value: c.phone }] : []).filter((p) => !contact.phones.some((x) => x.key === p.key));
        if (newPhones.length) contact.phones.push(...newPhones.map((p) => ({ ...p, primary: contact.phones.length === 0 })));
        if (!contact.jobTitle && c.jobTitle) contact.jobTitle = c.jobTitle;
        if (!contact.companyId && companyId) contact.companyId = companyId;
        if (!contact.leadIds.some((l) => l.equals(lead._id))) contact.leadIds.push(lead._id);
        // Consent history keeps every statement; the current consent changes only if the lead's is newer.
        contact.consentHistory.push(leadConsent as never);
        const currentAt = contact.consent?.capturedAt ? new Date(contact.consent.capturedAt).getTime() : 0;
        if (lead.consent.marketing !== 'UNKNOWN' && new Date(leadConsent.capturedAt).getTime() >= currentAt) contact.consent = leadConsent as never;
        contact.updatedBy = viewer.oid;
        contact.version += 1;
        await contact.save({ session });
      }

      // Deal (optional)
      let dealId: Types.ObjectId | null = null;
      if (body.deal) {
        dealId = await this.deals.create(
          req,
          tenant,
          convertViewer,
          {
            title: body.deal.title,
            ...(body.deal.pipelineId && { pipelineId: body.deal.pipelineId }),
            ...(body.deal.stageId && { stageId: body.deal.stageId }),
            amount: body.deal.amount ?? null,
            currency: body.deal.currency,
            expectedCloseDate: body.deal.expectedCloseDate ?? null,
            companyId: companyId ? String(companyId) : null,
            primaryContactId: String(contactId),
            contactIds: [String(contactId)],
            ownerId,
          } as never,
          { session, sourceLeadId: lead._id, audit: false, trustedLinks: true },
        );
      }

      // `conversion: null` matches both the default and documents created before M5.
      const marked = await LeadModel.updateOne(
        { _id: lead._id, organizationId: tenant.organizationId, conversion: null },
        { $set: { status: 'CONVERTED', conversion: { contactId, companyId, dealId, convertedBy: viewer.oid, convertedAt: now } }, $inc: { version: 1 } },
      ).session(session);
      if (marked.matchedCount !== 1) throw Errors.conflict('The lead was converted by someone else. Reload to see the result.');
      await this.contacts.activity.record(
        tenant,
        {
          type: 'LEAD_CONVERTED',
          actorId: viewer.oid,
          primary: { type: 'lead', id: lead._id },
          links: [{ type: 'contact', id: contactId }, ...(companyId ? [{ type: 'company' as const, id: companyId }] : []), ...(dealId ? [{ type: 'deal' as const, id: dealId }] : [])],
          data: { createdContact, createdCompany, createdDeal: Boolean(dealId), sourceType: lead.source.type },
        },
        session,
      );
      result = { contactId, companyId, dealId, createdContact, createdCompany, already: false };
    });

    const r = result as unknown as { contactId: Types.ObjectId; companyId: Types.ObjectId | null; dealId: Types.ObjectId | null; createdContact: boolean; createdCompany: boolean; already: boolean };
    if (!r.already) {
      await this.ctx.audit.recordFromRequest(req, {
        action: AUDIT_ACTIONS.LEAD_CONVERT,
        resourceType: 'Lead',
        resourceId: leadId,
        metadata: { contactId: String(r.contactId), companyId: r.companyId ? String(r.companyId) : null, dealId: r.dealId ? String(r.dealId) : null, contactMode: body.contact.mode, companyMode: body.company.mode, createdContact: r.createdContact, createdCompany: r.createdCompany },
      });
    }
    const refs = await new RefResolver(tenant, viewer).load({ contacts: [r.contactId], companies: [r.companyId], deals: [r.dealId] });
    return { contact: refs.contact(r.contactId)!, company: refs.company(r.companyId), deal: refs.deal(r.dealId), alreadyConverted: r.already };
  }
}
