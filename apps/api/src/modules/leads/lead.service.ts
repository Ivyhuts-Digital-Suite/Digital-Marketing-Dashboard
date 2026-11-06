import type { Request } from 'express';
import { Types, type ClientSession, type QueryFilter } from 'mongoose';
import { AUDIT_ACTIONS, DEFAULT_ALERT_THRESHOLDS, DEFAULT_CONVERSION_SETTINGS, LEAD_SOURCE_TYPE_LABELS, type LeadSourceType } from '@mp/shared';
import type {
  LeadActivityDto,
  LeadAttributionDto,
  LeadAttributionSettingsDto,
  LeadDetailDto,
  LeadListDto,
  LeadListItemDto,
  LeadRawPayloadDto,
  LeadReconciliationDto,
} from '@mp/types';
import type { CreateLeadInput, LeadExportQuery, LeadsQuery, UpdateLeadInput } from '@mp/validators';
import type { AppContext } from '../../app-context';
import { withTransaction } from '../../lib/database';
import { Errors } from '../../lib/errors';
import type { TenantContext } from '../../middleware/organization-context';
import { AuditLogModel } from '../audit/audit-log.model';
import { AdAccountModel } from '../integrations/models/ad-account.model';
import { AdGroupModel, AdModel, CampaignModel } from '../integrations/models/ad-entities.model';
import { OrganizationMemberModel } from '../members/member.model';
import { AnalyticsSettingsModel } from '../performance/models/analytics-settings.model';
import { PerformanceMetricModel } from '../performance/models/performance-metric.model';
import { UserModel } from '../users/user.model';
import { LeadAttributionService, loadAttributionSettings } from './attribution/attribution.service';
import type { LeadEventService } from './events/lead-event.service';
import { LeadInputError } from './ingestion/lead-ingestion.service';
import { emptyLeadInput } from './ingestion/types';
import { normalizeLeadInput } from './ingestion/normalization';
import { LeadIdentityModel, identityHash } from './models/lead-identity.model';
import { LeadIngestionEventModel } from './models/lead-ingestion-event.model';
import { LeadSourceModel } from './models/lead-source.model';
import { LeadModel, type Lead } from './models/lead.model';
import { endOfDayIn, startOfDayIn } from './zoned-time';
import { ownedAccess, withAccess, type CrmViewer } from '../crm/access';

/** Record-level access: members without `crm:access_all` see leads they own or that are shared with them. */
const scoped = <T extends Record<string, unknown>>(filter: T, viewer?: CrmViewer): T => (viewer ? (withAccess(filter, ownedAccess(viewer)) as T) : filter);

const EXPORT_LIMIT = 10_000;
const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const iso = (d: Date | null | undefined) => (d ? new Date(d).toISOString() : null);

type LeadDoc = Lead;

/** CSV cell with formula-injection protection (same rule as performance exports). */
function csvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  let text = String(value);
  if (/^[=+\-@\t\r]/.test(text) && !/^-?\d+(\.\d+)?$/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/**
 * Dashboard operations on leads. Every query is scoped to the request's organization;
 * every change is audited with identifiers and field names only (never values).
 */
export class LeadService {
  private readonly attribution = new LeadAttributionService();

  constructor(
    private readonly ctx: AppContext,
    private readonly events: LeadEventService,
  ) {}

  // ── Queries ────────────────────────────────────────────────────────────────

  private filter(tenant: TenantContext, q: Omit<LeadExportQuery, never>, viewer?: CrmViewer): QueryFilter<Lead> {
    const tz = tenant.organization.timezone || 'UTC';
    const filter: Record<string, unknown> = { organizationId: tenant.organizationId, 'duplicate.status': { $ne: 'MERGED' } };
    if (q.search) {
      const term = escapeRegex(q.search.trim());
      const digits = q.search.replace(/\D/g, '');
      filter.$or = [
        { 'contact.fullName': { $regex: term, $options: 'i' } },
        { 'contact.emailNormalized': { $regex: escapeRegex(q.search.trim().toLowerCase()) } },
        { 'contact.company': { $regex: term, $options: 'i' } },
        ...(digits.length >= 4 ? [{ 'contact.phoneKey': { $regex: escapeRegex(digits) } }] : []),
      ];
    }
    if (q.sourceTypes?.length) filter['source.type'] = { $in: q.sourceTypes };
    if (q.providers?.length) filter['source.provider'] = { $in: q.providers };
    if (q.sourceIds?.length) filter['source.sourceId'] = { $in: q.sourceIds.map((id) => new Types.ObjectId(id)) };
    if (q.campaignIds?.length) filter['attribution.campaignId'] = { $in: q.campaignIds.map((id) => new Types.ObjectId(id)) };
    if (q.attributionStatuses?.length) filter['attribution.status'] = { $in: q.attributionStatuses };
    if (q.statuses?.length) filter.status = { $in: q.statuses };
    if (q.owners?.length) {
      const ids = q.owners.filter((o) => o !== 'unassigned').map((id) => new Types.ObjectId(id));
      filter.ownerId = { $in: [...ids, ...(q.owners.includes('unassigned') ? [null] : [])] };
    }
    if (q.duplicate === 'possible') filter['duplicate.status'] = 'POSSIBLE';
    if (q.duplicate === 'merged') filter['duplicate.status'] = 'MERGED';
    if (q.from || q.to) {
      filter.receivedAt = { ...(q.from && { $gte: startOfDayIn(q.from, tz) }), ...(q.to && { $lt: endOfDayIn(q.to, tz) }) };
    }
    return scoped(filter, viewer) as QueryFilter<Lead>;
  }

  private async names(leads: Pick<LeadDoc, 'ownerId' | 'attribution' | 'source'>[]) {
    const ownerIds = [...new Set(leads.map((l) => l.ownerId).filter(Boolean).map(String))];
    const campaignIds = [...new Set(leads.map((l) => l.attribution.campaignId).filter(Boolean).map(String))];
    const sourceIds = [...new Set(leads.map((l) => l.source.sourceId).filter(Boolean).map(String))];
    const [users, campaigns, sources] = await Promise.all([
      ownerIds.length ? UserModel.find({ _id: { $in: ownerIds } }, { name: 1 }).lean() : [],
      campaignIds.length ? CampaignModel.find({ _id: { $in: campaignIds } }, { name: 1, externalId: 1, organizationId: 1 }).setOptions({ skipTenantGuard: true }).lean() : [],
      sourceIds.length ? LeadSourceModel.find({ _id: { $in: sourceIds } }, { name: 1 }).setOptions({ skipTenantGuard: true }).lean() : [],
    ]);
    return {
      users: new Map(users.map((u) => [String(u._id), u.name])),
      campaigns: new Map(campaigns.map((c) => [String(c._id), c])),
      sources: new Map(sources.map((s) => [String(s._id), s.name])),
    };
  }

  private listItem(lead: LeadDoc, n: Awaited<ReturnType<LeadService['names']>>): LeadListItemDto {
    const campaign = lead.attribution.campaignId ? n.campaigns.get(String(lead.attribution.campaignId)) : undefined;
    return {
      id: String(lead._id),
      name: lead.contact.fullName ?? lead.contact.company,
      email: lead.contact.email,
      phone: lead.contact.phone,
      company: lead.contact.company,
      status: lead.status,
      sourceType: lead.source.type,
      sourceName: lead.source.sourceId ? (n.sources.get(String(lead.source.sourceId)) ?? null) : lead.source.origin,
      provider: lead.source.provider,
      platform: lead.source.platform,
      attributionStatus: lead.attribution.status,
      campaignName: campaign?.name ?? (lead.attribution.campaignExternalId ? `ID ${lead.attribution.campaignExternalId}` : null),
      campaignId: campaign ? String(campaign._id) : null,
      owner: lead.ownerId ? { id: String(lead.ownerId), name: n.users.get(String(lead.ownerId)) ?? 'Former member' } : null,
      duplicateStatus: lead.duplicate.status,
      submissions: lead.submissions.length,
      isTest: lead.isTest,
      submittedAt: lead.submittedAt.toISOString(),
      receivedAt: lead.receivedAt.toISOString(),
    };
  }

  async list(tenant: TenantContext, q: LeadsQuery, viewer?: CrmViewer): Promise<LeadListDto> {
    const filter = this.filter(tenant, q, viewer);
    const dir = q.order === 'asc' ? 1 : -1;
    const sortField = { receivedAt: 'receivedAt', submittedAt: 'submittedAt', name: 'contact.fullName', status: 'status', updatedAt: 'updatedAt' }[q.sort];
    const [leads, total] = await Promise.all([
      LeadModel.find(filter, { message: 0, notes: 0, customFields: 0, touchpoints: 0 })
        .sort({ [sortField]: dir, _id: dir })
        .skip((q.page - 1) * q.limit)
        .limit(q.limit)
        .lean<LeadDoc[]>(),
      LeadModel.countDocuments(filter),
    ]);
    const n = await this.names(leads);
    return { leads: leads.map((l) => this.listItem(l, n)), pagination: { page: q.page, limit: q.limit, total, totalPages: Math.max(1, Math.ceil(total / q.limit)) } };
  }

  private async load(tenant: TenantContext, leadId: string, viewer?: CrmViewer): Promise<LeadDoc> {
    const lead = await LeadModel.findOne(scoped({ _id: new Types.ObjectId(leadId), organizationId: tenant.organizationId }, viewer)).lean<LeadDoc>();
    if (!lead) throw Errors.notFound('Lead');
    return lead;
  }

  async detail(tenant: TenantContext, leadId: string, viewer?: CrmViewer): Promise<LeadDetailDto> {
    const lead = await this.load(tenant, leadId, viewer);
    const org = tenant.organizationId;
    const a = lead.attribution;
    const candidateIds = lead.duplicate.candidates.map((c) => c.leadId);
    const userIds = [lead.ownerId, lead.createdBy, lead.manualAttribution?.assignedBy].filter(Boolean).map(String);
    const sourceIds = [...new Set([lead.source.sourceId, ...lead.submissions.map((s) => s.sourceId)].filter(Boolean).map(String))];
    const [users, account, campaign, adGroup, ad, candidates, mergedInto, sources, activity] = await Promise.all([
      UserModel.find({ _id: { $in: userIds } }, { name: 1 }).lean(),
      a.adAccountId ? AdAccountModel.findOne({ _id: a.adAccountId, organizationId: org }, { name: 1 }).lean() : null,
      a.campaignId ? CampaignModel.findOne({ _id: a.campaignId, organizationId: org }, { name: 1, externalId: 1 }).lean() : null,
      a.adGroupId ? AdGroupModel.findOne({ _id: a.adGroupId, organizationId: org }, { name: 1, externalId: 1 }).lean() : null,
      a.adId ? AdModel.findOne({ _id: a.adId, organizationId: org }, { name: 1, externalId: 1 }).lean() : null,
      candidateIds.length ? LeadModel.find(scoped({ _id: { $in: candidateIds }, organizationId: org }, viewer), { contact: 1, receivedAt: 1 }).lean<LeadDoc[]>() : [],
      lead.duplicate.mergedIntoId ? LeadModel.findOne({ _id: lead.duplicate.mergedIntoId, organizationId: org }, { contact: 1 }).lean<LeadDoc>() : null,
      sourceIds.length ? LeadSourceModel.find({ _id: { $in: sourceIds }, organizationId: org }, { name: 1 }).lean() : [],
      AuditLogModel.find({ organizationId: org, resourceType: 'Lead', resourceId: String(lead._id) }).sort({ createdAt: -1 }).limit(100).populate('actorUserId', 'name').lean(),
    ]);
    const userName = new Map(users.map((u) => [String(u._id), u.name]));
    const sourceName = new Map(sources.map((s) => [String(s._id), s.name]));
    const ref = (id: Types.ObjectId | null) => (id ? { id: String(id), name: userName.get(String(id)) ?? 'Former member' } : null);
    const entityRef = (doc: { _id: Types.ObjectId; name: string; externalId: string } | null, externalId: string | null) =>
      doc ? { id: String(doc._id), externalId: doc.externalId, name: doc.name } : externalId ? { id: null, externalId, name: null } : null;

    const attribution: LeadAttributionDto = {
      status: a.status,
      confidence: a.confidence,
      model: a.model,
      lookbackDays: a.lookbackDays,
      channel: a.channel,
      provider: a.provider,
      adAccount: account ? { id: String(account._id), name: account.name } : null,
      campaign: entityRef(campaign, a.campaignExternalId),
      adGroup: entityRef(adGroup, a.adGroupExternalId),
      ad: entityRef(ad, a.adExternalId),
      touchIndex: a.touchIndex,
      evidence: a.evidence,
      calculatedAt: a.calculatedAt.toISOString(),
      manual: lead.manualAttribution ? { assignedBy: ref(lead.manualAttribution.assignedBy), assignedAt: new Date(lead.manualAttribution.assignedAt).toISOString(), note: lead.manualAttribution.note } : null,
    };

    return {
      id: String(lead._id),
      version: lead.version,
      status: lead.status,
      contact: {
        fullName: lead.contact.fullName,
        firstName: lead.contact.firstName,
        lastName: lead.contact.lastName,
        email: lead.contact.email,
        phone: lead.contact.phone,
        phoneE164: lead.contact.phoneE164,
        company: lead.contact.company,
        jobTitle: lead.contact.jobTitle,
        city: lead.contact.city,
        country: lead.contact.country,
        postalCode: lead.contact.postalCode,
      },
      message: lead.message,
      notes: lead.notes,
      source: {
        type: lead.source.type,
        sourceId: lead.source.sourceId ? String(lead.source.sourceId) : null,
        sourceName: lead.source.sourceId ? (sourceName.get(String(lead.source.sourceId)) ?? null) : null,
        provider: lead.source.provider,
        providerAccountId: lead.source.providerAccountId,
        providerLeadId: lead.source.providerLeadId,
        formId: lead.source.formId,
        formName: lead.source.formName,
        pageId: lead.source.pageId,
        platform: lead.source.platform,
        isOrganic: lead.source.isOrganic,
        origin: lead.source.origin,
      },
      landingPageUrl: lead.landingPageUrl,
      referrer: lead.referrer,
      utm: lead.utm,
      clickIds: lead.clickIds,
      touchpoints: lead.touchpoints,
      attribution,
      consent: { ...lead.consent, capturedAt: iso(lead.consent.capturedAt) },
      communicationPreferences: lead.communicationPreferences,
      owner: ref(lead.ownerId),
      customFields: lead.customFields ?? {},
      submissions: lead.submissions.map((s) => ({
        sourceType: s.sourceType,
        sourceName: s.sourceId ? (sourceName.get(String(s.sourceId)) ?? null) : null,
        provider: s.provider,
        providerLeadId: s.providerLeadId,
        eventId: s.eventId ? String(s.eventId) : null,
        message: s.message ?? null,
        submittedAt: new Date(s.submittedAt).toISOString(),
        receivedAt: new Date(s.receivedAt).toISOString(),
        joinedBy: s.joinedBy,
      })),
      duplicate: {
        status: lead.duplicate.status,
        candidates: lead.duplicate.candidates.map((c) => {
          const other = candidates.find((x) => x._id.equals(c.leadId));
          return { id: String(c.leadId), name: other?.contact.fullName ?? other?.contact.company ?? null, email: other?.contact.email ?? null, phone: other?.contact.phone ?? null, receivedAt: iso(other?.receivedAt), reasons: c.reasons };
        }),
        mergedInto: mergedInto ? { id: String(mergedInto._id), name: mergedInto.contact.fullName ?? mergedInto.contact.company } : null,
        resolvedAt: iso(lead.duplicate.resolvedAt),
      },
      activity: activity.map(
        (log): LeadActivityDto => ({
          id: String(log._id),
          action: log.action,
          actor: log.actorUserId && typeof log.actorUserId === 'object' && 'name' in log.actorUserId ? { id: String(log.actorUserId._id), name: String(log.actorUserId.name) } : null,
          actorType: log.actorType,
          metadata: log.metadata ?? {},
          createdAt: log.createdAt.toISOString(),
        }),
      ),
      isTest: lead.isTest,
      erased: Boolean(lead.erasedAt),
      createdVia: lead.createdVia,
      createdBy: ref(lead.createdBy),
      submittedAt: lead.submittedAt.toISOString(),
      receivedAt: lead.receivedAt.toISOString(),
      updatedAt: lead.updatedAt.toISOString(),
      canViewRawPayload: tenant.permissions.includes('leads:manage'),
    };
  }

  // ── Changes ────────────────────────────────────────────────────────────────

  private async assertMember(tenant: TenantContext, userId: string | null | undefined) {
    if (!userId) return;
    const member = await OrganizationMemberModel.findOne({ organizationId: tenant.organizationId, userId: new Types.ObjectId(userId), status: 'ACTIVE' }).lean();
    if (!member) throw Errors.validation([{ path: 'body.ownerId', message: 'The owner must be an active member of this organization' }]);
  }

  private async assertCampaign(tenant: TenantContext, attribution: { campaignId: string; adGroupId?: string | undefined; adId?: string | undefined }) {
    const campaign = await CampaignModel.findOne({ _id: attribution.campaignId, organizationId: tenant.organizationId }).lean();
    if (!campaign) throw Errors.validation([{ path: 'body.attribution.campaignId', message: 'Unknown campaign' }]);
    if (attribution.adGroupId && !(await AdGroupModel.exists({ _id: attribution.adGroupId, organizationId: tenant.organizationId, campaignId: campaign._id }))) {
      throw Errors.validation([{ path: 'body.attribution.adGroupId', message: 'The ad group does not belong to the campaign' }]);
    }
    if (attribution.adId && !(await AdModel.exists({ _id: attribution.adId, organizationId: tenant.organizationId, campaignId: campaign._id }))) {
      throw Errors.validation([{ path: 'body.attribution.adId', message: 'The ad does not belong to the campaign' }]);
    }
  }

  /** Manual entry: never merged automatically; possible duplicates are flagged for review. */
  async create(req: Request, tenant: TenantContext, userId: Types.ObjectId, body: CreateLeadInput, viewer?: CrmViewer) {
    if (viewer && !viewer.canAssign) {
      if (body.ownerId && body.ownerId !== viewer.userId) throw Errors.forbidden('You can only create leads you own. Ask a manager to assign them to someone else.');
      body = { ...body, ownerId: viewer.userId };
    }
    await this.assertMember(tenant, body.ownerId);
    if (body.attribution) await this.assertCampaign(tenant, body.attribution);
    const input = emptyLeadInput('MANUAL', new Date());
    Object.assign(input, {
      origin: body.origin ?? null,
      contact: { fullName: body.fullName, firstName: body.firstName, lastName: body.lastName, email: body.email, phone: body.phone, company: body.company, jobTitle: body.jobTitle, city: body.city, country: body.country, postalCode: body.postalCode },
      message: body.message ?? null,
      customFields: body.customFields ?? {},
      consent: { marketing: body.consent?.marketing ?? 'UNKNOWN', text: body.consent?.text ?? null, version: body.consent?.version ?? null, method: body.consent ? 'manual' : 'none' },
      communicationPreferences: body.communicationPreferences ?? {},
    });
    try {
      const result = await this.events.ingestion.ingest(tenant, input, {
        eventId: null,
        policy: 'flag',
        createdVia: 'manual',
        actorUserId: userId,
        status: body.status,
        ownerId: body.ownerId ? new Types.ObjectId(body.ownerId) : null,
        notes: body.notes ?? null,
        manualAttribution: body.attribution
          ? { campaignId: new Types.ObjectId(body.attribution.campaignId), adGroupId: body.attribution.adGroupId ? new Types.ObjectId(body.attribution.adGroupId) : null, adId: body.attribution.adId ? new Types.ObjectId(body.attribution.adId) : null, note: body.attribution.note ?? null }
          : null,
      });
      await this.ctx.audit.recordFromRequest(req, {
        action: AUDIT_ACTIONS.LEAD_CREATE,
        resourceType: 'Lead',
        resourceId: result.leadId,
        metadata: { sourceType: 'MANUAL', outcome: result.outcome, manualAttribution: Boolean(body.attribution), ownerAssigned: Boolean(body.ownerId) },
      });
      return { leadId: String(result.leadId), possibleDuplicate: result.outcome === 'possible_duplicate' };
    } catch (error) {
      if (error instanceof LeadInputError) throw Errors.validation([{ path: 'body.email', message: error.message }]);
      throw error;
    }
  }

  async update(req: Request, tenant: TenantContext, leadId: string, body: UpdateLeadInput, viewer?: CrmViewer) {
    const lead = await LeadModel.findOne(scoped({ _id: new Types.ObjectId(leadId), organizationId: tenant.organizationId }, viewer));
    if (!lead) throw Errors.notFound('Lead');
    if (lead.erasedAt) throw Errors.conflict('This lead was erased and cannot be edited');
    if (body.version !== undefined && body.version !== lead.version) throw Errors.conflict('The lead was changed by someone else. Reload and try again.');
    if (viewer && !viewer.canAssign && body.ownerId !== undefined && (body.ownerId ?? null) !== (lead.ownerId ? String(lead.ownerId) : null)) throw Errors.forbidden('Changing the owner of a lead requires the assign permission');
    await this.assertMember(tenant, body.ownerId);

    const changed: string[] = [];
    const contactKeys = ['fullName', 'firstName', 'lastName', 'email', 'phone', 'company', 'jobTitle', 'city', 'country', 'postalCode'] as const;
    const contactPatch = Object.fromEntries(contactKeys.filter((k) => body[k] !== undefined).map((k) => [k, body[k] ?? null]));
    if (Object.keys(contactPatch).length) {
      // Plain object: spreading the Mongoose subdocument would copy internals, not the fields.
      const next = { ...lead.toObject().contact, ...contactPatch };
      const normalized = normalizeLeadInput({ ...emptyLeadInput('MANUAL', lead.submittedAt), contact: next });
      for (const key of Object.keys(contactPatch)) changed.push(`contact.${key}`);
      Object.assign(lead.contact, normalized.contact);
    }
    if (body.message !== undefined) {
      lead.message = body.message ?? null;
      changed.push('message')
    }
    if (body.notes !== undefined) {
      lead.notes = body.notes ?? null;
      changed.push('notes')
    }
    if (body.status !== undefined && body.status !== lead.status) {
      lead.status = body.status;
      changed.push('status')
    }
    if (body.consent) {
      lead.consent = { marketing: body.consent.marketing, text: body.consent.text ?? null, version: body.consent.version ?? null, method: 'manual', capturedAt: new Date() };
      changed.push('consent');
    }
    if (body.communicationPreferences) {
      lead.communicationPreferences = { ...lead.toObject().communicationPreferences, ...body.communicationPreferences };
      changed.push('communicationPreferences')
    }
    if (body.customFields) {
      lead.customFields = { ...lead.customFields, ...body.customFields };
      lead.markModified('customFields');
      changed.push('customFields');
    }
    const previousOwner = lead.ownerId ? String(lead.ownerId) : null;
    const ownerChanged = body.ownerId !== undefined && (body.ownerId ?? null) !== previousOwner;
    if (ownerChanged) lead.ownerId = body.ownerId ? new Types.ObjectId(body.ownerId) : null;
    if (!changed.length && !ownerChanged) return this.detail(tenant, leadId);
    lead.version += 1;

    await withTransaction(async (session) => {
      await lead.save({ session });
      // Keep identity keys in sync with edited contact details (only keys this lead owns).
      if (changed.includes('contact.email') || changed.includes('contact.phone')) await this.reclaimIdentities(tenant, lead, session);
    });
    if (changed.length) await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.LEAD_UPDATE, resourceType: 'Lead', resourceId: lead._id, metadata: { fields: changed, status: changed.includes('status') ? lead.status : undefined } });
    if (ownerChanged) await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.LEAD_ASSIGN, resourceType: 'Lead', resourceId: lead._id, metadata: { from: previousOwner, to: body.ownerId ?? null } });
    return this.detail(tenant, leadId);
  }

  private async reclaimIdentities(tenant: TenantContext, lead: InstanceType<typeof LeadModel>, session: ClientSession) {
    await LeadIdentityModel.deleteMany({ organizationId: tenant.organizationId, leadId: lead._id }).session(session);
    const keys = [
      lead.contact.emailNormalized ? { kind: 'email' as const, valueHash: identityHash('email', lead.contact.emailNormalized) } : null,
      lead.contact.phoneKey ? { kind: 'phone' as const, valueHash: identityHash('phone', lead.contact.phoneKey) } : null,
    ].filter((k): k is { kind: 'email' | 'phone'; valueHash: string } => Boolean(k));
    for (const key of keys) {
      const taken = await LeadIdentityModel.findOne({ organizationId: tenant.organizationId, ...key }).session(session).lean();
      if (!taken) await LeadIdentityModel.create([{ organizationId: tenant.organizationId, ...key, leadId: lead._id }], { session });
    }
  }

  async updateAttribution(req: Request, tenant: TenantContext, userId: Types.ObjectId, leadId: string, body: { action: 'assign'; campaignId: string; adGroupId?: string | undefined; adId?: string | undefined; note?: string | undefined } | { action: 'clear_manual' } | { action: 'recalculate' }, viewer?: CrmViewer) {
    const lead = await LeadModel.findOne(scoped({ _id: new Types.ObjectId(leadId), organizationId: tenant.organizationId }, viewer));
    if (!lead) throw Errors.notFound('Lead');
    const before = { status: lead.attribution.status, campaignId: lead.attribution.campaignId ? String(lead.attribution.campaignId) : null };
    if (body.action === 'assign') {
      await this.assertCampaign(tenant, body);
      lead.manualAttribution = {
        campaignId: new Types.ObjectId(body.campaignId),
        adGroupId: body.adGroupId ? new Types.ObjectId(body.adGroupId) : null,
        adId: body.adId ? new Types.ObjectId(body.adId) : null,
        note: body.note ?? null,
        assignedBy: userId,
        assignedAt: new Date(),
      };
    } else if (body.action === 'clear_manual') {
      lead.manualAttribution = null;
    }
    lead.markModified('manualAttribution');
    await this.attribution.apply(tenant, lead, await loadAttributionSettings(tenant));
    lead.version += 1;
    await lead.save();
    await this.ctx.audit.recordFromRequest(req, {
      action: AUDIT_ACTIONS.LEAD_ATTRIBUTION_UPDATE,
      resourceType: 'Lead',
      resourceId: lead._id,
      metadata: { action: body.action, before, after: { status: lead.attribution.status, campaignId: lead.attribution.campaignId ? String(lead.attribution.campaignId) : null } },
    });
    return this.detail(tenant, leadId);
  }

  /**
   * Resolves a POSSIBLE duplicate. `merge` folds this lead into the target: every submission,
   * touchpoint and provider ID moves to the target (provenance and attribution evidence are
   * kept), missing contact fields are filled, and this lead is kept as a MERGED tombstone.
   */
  async resolveDuplicate(req: Request, tenant: TenantContext, userId: Types.ObjectId, leadId: string, body: { action: 'merge'; targetLeadId: string } | { action: 'not_duplicate' }, viewer?: CrmViewer) {
    const org = tenant.organizationId;
    await this.load(tenant, leadId, viewer);
    if (body.action === 'merge') await this.load(tenant, body.targetLeadId, viewer);
    if (body.action === 'not_duplicate') {
      const updated = await LeadModel.findOneAndUpdate(
        { _id: leadId, organizationId: org, 'duplicate.status': 'POSSIBLE' },
        { $set: { 'duplicate.status': 'NOT_DUPLICATE', 'duplicate.resolvedBy': userId, 'duplicate.resolvedAt': new Date() }, $inc: { version: 1 } },
      );
      if (!updated) throw Errors.conflict('This lead is not marked as a possible duplicate');
      await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.LEAD_DUPLICATE_RESOLVE, resourceType: 'Lead', resourceId: leadId, metadata: { action: 'not_duplicate' } });
      return this.detail(tenant, leadId);
    }
    if (body.targetLeadId === leadId) throw Errors.validation([{ path: 'body.targetLeadId', message: 'A lead cannot be merged into itself' }]);
    const settings = await loadAttributionSettings(tenant);
    await withTransaction(async (session) => {
      // Sequential: operations on one transaction session must not run concurrently.
      const source = await LeadModel.findOne({ _id: leadId, organizationId: org }).session(session);
      const target = await LeadModel.findOne({ _id: body.targetLeadId, organizationId: org }).session(session);
      if (!source || !target) throw Errors.notFound('Lead');
      if (source.duplicate.status === 'MERGED' || target.duplicate.status === 'MERGED' || source.erasedAt || target.erasedAt) throw Errors.conflict('Merged or erased leads cannot be merged');
      // Plain copies: Mongoose subdocuments must not be moved between documents as-is.
      const plain = source.toObject();
      const keys = [...plain.providerLeadKeys];
      source.providerLeadKeys = [];
      source.duplicate = { status: 'MERGED', candidates: [], mergedIntoId: target._id, resolvedBy: userId, resolvedAt: new Date() };
      source.status = 'ARCHIVED';
      source.version += 1;
      await source.save({ session });

      const targetContact = target.contact as unknown as Record<string, unknown>;
      for (const [key, value] of Object.entries(plain.contact)) {
        if (value && !targetContact[key]) targetContact[key] = value;
      }
      target.touchpoints.push(...plain.touchpoints);
      target.submissions.push(...plain.submissions.map((s) => ({ ...s, joinedBy: 'manual_merge' as const })));
      target.providerLeadKeys.push(...keys);
      if (plain.submittedAt < target.submittedAt) target.submittedAt = plain.submittedAt;
      if (!target.message && plain.message) target.message = plain.message;
      target.duplicate.candidates = target.duplicate.candidates.filter((c) => !c.leadId.equals(source._id));
      if (!target.duplicate.candidates.length && target.duplicate.status === 'POSSIBLE') target.duplicate.status = 'NONE';
      await this.attribution.apply(tenant, target, settings);
      target.version += 1;
      await target.save({ session });
      await LeadIdentityModel.updateMany({ organizationId: org, leadId: source._id }, { $set: { leadId: target._id } }).session(session);
      await LeadIngestionEventModel.updateMany({ organizationId: org, leadId: source._id }, { $set: { leadId: target._id } }).session(session);
    });
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.LEAD_DUPLICATE_RESOLVE, resourceType: 'Lead', resourceId: leadId, metadata: { action: 'merge', targetLeadId: body.targetLeadId } });
    return this.detail(tenant, body.targetLeadId);
  }

  /**
   * Data-subject erasure: personal data, touchpoint URLs, identity keys and raw payloads are
   * removed; a tombstone keeps source, status and attribution so aggregate counts stay correct.
   */
  async erase(req: Request, tenant: TenantContext, leadId: string, viewer?: CrmViewer) {
    const org = tenant.organizationId;
    await this.load(tenant, leadId, viewer);
    await withTransaction(async (session) => {
      const lead = await LeadModel.findOne({ _id: leadId, organizationId: org }).session(session);
      if (!lead) throw Errors.notFound('Lead');
      if (lead.erasedAt) return;
      lead.contact = { fullName: null, firstName: null, lastName: null, email: null, emailNormalized: null, phone: null, phoneKey: null, phoneE164: null, company: null, jobTitle: null, city: null, country: null, postalCode: null };
      lead.message = null;
      lead.notes = null;
      lead.customFields = {};
      lead.markModified('customFields');
      lead.submissions.forEach((s) => (s.message = null));
      lead.touchpoints.forEach((t) => {
        t.landingPageUrl = null;
        t.referrer = null;
        t.clickIds = { gclid: null, gbraid: null, wbraid: null, fbclid: null, fbc: null, fbp: null, msclkid: null };
      });
      lead.landingPageUrl = null;
      lead.referrer = null;
      lead.clickIds = { gclid: null, gbraid: null, wbraid: null, fbclid: null, fbc: null, fbp: null, msclkid: null };
      lead.erasedAt = new Date();
      lead.version += 1;
      await lead.save({ session });
      await LeadIdentityModel.deleteMany({ organizationId: org, leadId: lead._id }).session(session);
      await LeadIngestionEventModel.updateMany({ organizationId: org, leadId: lead._id }, { $set: { payload: null, payloadPurgedAt: new Date(), 'summary.fieldNames': [] } }).session(session);
    });
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.LEAD_ERASE, resourceType: 'Lead', resourceId: leadId, metadata: {} }, { critical: true });
  }

  async rawPayloads(req: Request, tenant: TenantContext, leadId: string, viewer?: CrmViewer): Promise<LeadRawPayloadDto[]> {
    const lead = await this.load(tenant, leadId, viewer);
    const payloads = await this.events.rawPayloads(tenant, lead._id);
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.LEAD_RAW_PAYLOAD_VIEW, resourceType: 'Lead', resourceId: leadId, metadata: { events: payloads.length } });
    return payloads;
  }

  // ── Export ─────────────────────────────────────────────────────────────────

  async export(req: Request, tenant: TenantContext, q: LeadExportQuery, viewer?: CrmViewer): Promise<{ filename: string; csv: string; rows: number }> {
    const filter = this.filter(tenant, q, viewer);
    const leads = await LeadModel.find(filter, { notes: 0, touchpoints: 0, customFields: 0 }).sort({ receivedAt: -1 }).limit(EXPORT_LIMIT).lean<LeadDoc[]>();
    const n = await this.names(leads);
    const header = ['Lead ID', 'Received', 'Submitted', 'Status', 'Name', 'Email', 'Phone', 'Company', 'Job title', 'Source', 'Source name', 'Provider', 'Platform', 'Form ID', 'Attribution', 'Confidence', 'Channel', 'Campaign', 'Campaign ID', 'Ad group ID', 'Ad ID', 'utm_source', 'utm_medium', 'utm_campaign', 'Marketing consent', 'Owner', 'Duplicate', 'Submissions'];
    const lines = [header.join(',')];
    for (const lead of leads) {
      const item = this.listItem(lead, n);
      lines.push(
        [
          item.id, item.receivedAt, item.submittedAt, lead.status, lead.contact.fullName, lead.contact.email, lead.contact.phone, lead.contact.company, lead.contact.jobTitle,
          LEAD_SOURCE_TYPE_LABELS[lead.source.type], item.sourceName, lead.source.provider, lead.source.platform, lead.source.formId,
          lead.attribution.status, lead.attribution.confidence, lead.attribution.channel, item.campaignName, lead.attribution.campaignExternalId, lead.attribution.adGroupExternalId, lead.attribution.adExternalId,
          lead.utm?.source, lead.utm?.medium, lead.utm?.campaign, lead.consent.marketing, item.owner?.name, lead.duplicate.status, lead.submissions.length,
        ]
          .map(csvCell)
          .join(','),
      );
    }
    const stamp = new Date().toISOString().slice(0, 10);
    await this.ctx.audit.recordFromRequest(req, {
      action: AUDIT_ACTIONS.LEAD_EXPORT,
      resourceType: 'Lead',
      metadata: { rows: leads.length, truncated: leads.length >= EXPORT_LIMIT, filters: { ...q, search: q.search ? '[search]' : undefined } },
    });
    return { filename: `leads_${stamp}.csv`, csv: lines.join('\r\n'), rows: leads.length };
  }

  // ── Attribution settings ──────────────────────────────────────────────────

  async attributionSettings(tenant: TenantContext): Promise<LeadAttributionSettingsDto> {
    return loadAttributionSettings(tenant);
  }

  /** Saves the model / window and recalculates every lead from its stored touchpoints. */
  async updateAttributionSettings(req: Request, tenant: TenantContext, userId: Types.ObjectId, body: LeadAttributionSettingsDto) {
    const before = await loadAttributionSettings(tenant);
    await AnalyticsSettingsModel.updateOne(
      { organizationId: tenant.organizationId },
      { $set: { leadAttribution: body, updatedBy: userId }, $setOnInsert: { conversions: DEFAULT_CONVERSION_SETTINGS, alertThresholds: DEFAULT_ALERT_THRESHOLDS } },
      { upsert: true },
    );
    let recalculated = 0;
    const cursor = LeadModel.find({ organizationId: tenant.organizationId, 'duplicate.status': { $ne: 'MERGED' } }).cursor();
    for await (const lead of cursor) {
      await this.attribution.apply(tenant, lead, body);
      await lead.save();
      recalculated += 1;
    }
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.LEAD_ATTRIBUTION_SETTINGS_UPDATE, resourceType: 'AnalyticsSettings', metadata: { before, after: body, recalculated } });
    return { settings: body, recalculated };
  }

  // ── Reconciliation ─────────────────────────────────────────────────────────

  async reconciliation(tenant: TenantContext, q: { from: string; to: string; providers?: Array<'GOOGLE_ADS' | 'META_ADS'> | undefined }): Promise<LeadReconciliationDto> {
    const org = tenant.organizationId;
    const tz = tenant.organization.timezone || 'UTC';
    const leadMatch: Record<string, unknown> = {
      organizationId: org,
      'duplicate.status': { $ne: 'MERGED' },
      isTest: false,
      submittedAt: { $gte: startOfDayIn(q.from, tz), $lt: endOfDayIn(q.to, tz) },
    };
    const [statusAgg, sourceAgg, providerAgg, campaignAgg, platformAgg, platformCampaignAgg] = await Promise.all([
      LeadModel.aggregate<{ _id: { attribution: string; status: string }; count: number }>([{ $match: leadMatch }, { $group: { _id: { attribution: '$attribution.status', status: '$status' }, count: { $sum: 1 } } }]),
      LeadModel.aggregate<{ _id: LeadSourceType; count: number }>([{ $match: leadMatch }, { $group: { _id: '$source.type', count: { $sum: 1 } } }]),
      LeadModel.aggregate<{ _id: { provider: string | null; sourceType: string; attributed: boolean }; count: number }>([
        { $match: leadMatch },
        { $group: { _id: { provider: '$attribution.provider', sourceType: '$source.type', attributed: { $in: ['$attribution.status', ['ATTRIBUTED', 'MANUAL']] } }, count: { $sum: 1 } } },
      ]),
      LeadModel.aggregate<{ _id: Types.ObjectId; count: number; qualified: number }>([
        { $match: { ...leadMatch, 'attribution.campaignId': { $ne: null } } },
        { $group: { _id: '$attribution.campaignId', count: { $sum: 1 }, qualified: { $sum: { $cond: [{ $in: ['$status', ['QUALIFIED', 'CONVERTED']] }, 1, 0] } } } },
      ]),
      PerformanceMetricModel.aggregate<{ _id: string; leads: number; tracked: number }>([
        { $match: { organizationId: org, level: 'CAMPAIGN', breakdownType: null, date: { $gte: q.from, $lte: q.to }, ...(q.providers?.length && { provider: { $in: q.providers } }) } },
        { $group: { _id: '$provider', leads: { $sum: { $ifNull: ['$metrics.leads', 0] } }, tracked: { $sum: { $cond: [{ $gt: ['$metrics.leads', null] }, 1, 0] } } } },
      ]),
      PerformanceMetricModel.aggregate<{ _id: { account: Types.ObjectId; campaign: string }; leads: number; tracked: number }>([
        { $match: { organizationId: org, level: 'CAMPAIGN', breakdownType: null, date: { $gte: q.from, $lte: q.to }, ...(q.providers?.length && { provider: { $in: q.providers } }) } },
        { $group: { _id: { account: '$adAccountId', campaign: '$campaignExternalId' }, leads: { $sum: { $ifNull: ['$metrics.leads', 0] } }, tracked: { $sum: { $cond: [{ $gt: ['$metrics.leads', null] }, 1, 0] } } } },
        { $match: { tracked: { $gt: 0 } } },
        { $sort: { leads: -1 } },
        { $limit: 100 },
      ]),
    ]);

    const sumWhere = (pred: (a: string, s: string) => boolean) => statusAgg.filter((r) => pred(r._id.attribution, r._id.status)).reduce((s, r) => s + r.count, 0);
    const providers = (q.providers?.length ? q.providers : (['GOOGLE_ADS', 'META_ADS'] as const)).slice();
    const formType = { GOOGLE_ADS: 'GOOGLE_ADS_LEAD_FORM', META_ADS: 'META_LEAD_AD' } as const;

    // Campaign rows: union of campaigns with CRM leads and campaigns with platform-reported leads.
    const crmByCampaign = new Map(campaignAgg.map((r) => [String(r._id), r]));
    const platformCampaigns = platformCampaignAgg.length
      ? await CampaignModel.find({ organizationId: org, $or: platformCampaignAgg.map((r) => ({ adAccountId: r._id.account, externalId: r._id.campaign })) }, { name: 1, provider: 1, adAccountId: 1, externalId: 1 }).lean()
      : [];
    const platformByCampaignId = new Map<string, number>();
    for (const row of platformCampaignAgg) {
      const campaign = platformCampaigns.find((c) => c.adAccountId.equals(row._id.account) && c.externalId === row._id.campaign);
      if (campaign) platformByCampaignId.set(String(campaign._id), row.leads);
    }
    const ids = [...new Set([...crmByCampaign.keys(), ...platformByCampaignId.keys()])];
    const campaignDocs = ids.length ? await CampaignModel.find({ organizationId: org, _id: { $in: ids } }, { name: 1, provider: 1 }).lean() : [];
    const campaigns = campaignDocs
      .filter((c) => !q.providers?.length || q.providers.includes(c.provider))
      .map((c) => {
        const crm = crmByCampaign.get(String(c._id));
        const platform = platformByCampaignId.has(String(c._id)) ? platformByCampaignId.get(String(c._id))! : null;
        return {
          campaignId: String(c._id),
          name: c.name,
          provider: c.provider,
          platformReportedLeads: platform,
          crmLeads: crm?.count ?? 0,
          crmQualified: crm?.qualified ?? 0,
          difference: platform === null ? null : Math.round(((crm?.count ?? 0) - platform) * 100) / 100,
        };
      })
      .sort((a, b) => Math.max(b.crmLeads, b.platformReportedLeads ?? 0) - Math.max(a.crmLeads, a.platformReportedLeads ?? 0))
      .slice(0, 50);

    return {
      range: { from: q.from, to: q.to },
      timezone: tz,
      totals: {
        crmLeads: sumWhere(() => true),
        attributed: sumWhere((a) => a === 'ATTRIBUTED'),
        partial: sumWhere((a) => a === 'PARTIAL'),
        unattributed: sumWhere((a) => a === 'UNATTRIBUTED'),
        organicOrReferral: sumWhere((a) => a === 'ORGANIC' || a === 'REFERRAL' || a === 'DIRECT'),
        manual: sumWhere((a) => a === 'MANUAL'),
        qualified: sumWhere((_a, s) => s === 'QUALIFIED' || s === 'CONVERTED'),
        bySource: sourceAgg.map((r) => ({ sourceType: r._id, count: r.count })).sort((a, b) => b.count - a.count),
      },
      platforms: providers.map((provider) => {
        const platform = platformAgg.find((r) => r._id === provider);
        return {
          provider,
          platformReportedLeads: platform && platform.tracked > 0 ? Math.round(platform.leads * 100) / 100 : null,
          crmLeadsFromProviderForms: providerAgg.filter((r) => r._id.sourceType === formType[provider]).reduce((s, r) => s + r.count, 0),
          crmLeadsAttributed: providerAgg.filter((r) => r._id.provider === provider && r._id.attributed).reduce((s, r) => s + r.count, 0),
        };
      }),
      campaigns,
      notes: [
        'Platform-reported leads come from the ad platforms (M3 performance data, using the lead definitions in Settings → Analytics). CRM leads are individual records received by this platform. They are separate measurements and are never added together.',
        'Differences are expected: attribution windows and view-through credit, conversions the platform models or attributes later, people who did not consent to data sharing, leads the API does not expose, test leads, and duplicates removed here.',
        `Platform figures use each ad account's reporting days; CRM leads use submission time in the organization time zone (${tz}).`,
      ],
    };
  }
}

export type { LeadDoc };
