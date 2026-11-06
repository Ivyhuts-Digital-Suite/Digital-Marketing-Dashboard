import type { Request } from 'express';
import { Types, type ClientSession } from 'mongoose';
import { AUDIT_ACTIONS, normalizeCompanyName, normalizeDomain } from '@mp/shared';
import type { CompanyDto, CompanyListItemDto, Paginated } from '@mp/types';
import type { CompaniesQuery, CreateCompanyInput, UpdateCompanyInput } from '@mp/validators';
import type { AppContext } from '../../app-context';
import { withTransaction } from '../../lib/database';
import { AppError, Errors } from '../../lib/errors';
import type { TenantContext } from '../../middleware/organization-context';
import { assertCanAssign, ownedAccess, ownerForCreate, withAccess, type CrmViewer } from './access';
import { CrmActivityService } from './activity.service';
import { escapeRegex, money, paginated, toCsv } from './dto';
import { CompanyModel, type Company } from './models/company.model';
import { ContactModel } from './models/contact.model';
import { DealModel } from './models/deal.model';
import { MeetingModel, NoteModel, TaskModel } from './models/work.models';
import { PipelineModel } from './models/pipeline.model';
import { assertMembers, RefResolver } from './references';

const isDuplicateKey = (error: unknown) => (error as { code?: number })?.code === 11000;

export class CompanyExistsError extends AppError {
  constructor(companyId: string | null) {
    super(409, 'CONFLICT', 'A company with this domain already exists', companyId ? [{ path: 'companyId', message: companyId }] : []);
  }
}

/** Domain from an explicit domain or the website. Invalid input → validation error. */
function resolveDomain(domain: string | undefined, website: string | undefined): string | null {
  if (domain) {
    const d = normalizeDomain(domain);
    if (!d) throw Errors.validation([{ path: 'body.domain', message: 'Must be a domain like example.com' }]);
    return d;
  }
  return website ? normalizeDomain(website) : null;
}

/**
 * Companies. The normalized domain is unique per organization (database-enforced); names
 * give possible-duplicate hints only.
 */
export class CompanyService {
  readonly activity = new CrmActivityService();

  constructor(private readonly ctx: AppContext) {}

  async load(tenant: TenantContext, viewer: CrmViewer, id: string, session?: ClientSession) {
    const query = CompanyModel.findOne(withAccess({ _id: new Types.ObjectId(id), organizationId: tenant.organizationId }, ownedAccess(viewer)));
    const company = await (session ? query.session(session) : query);
    if (!company) throw Errors.notFound('Company');
    return company;
  }

  async findByDomain(tenant: { organizationId: Types.ObjectId }, domain: string | null) {
    if (!domain) return null;
    return CompanyModel.findOne({ organizationId: tenant.organizationId, domain }).lean<Company>();
  }

  async create(req: Request, tenant: TenantContext, viewer: CrmViewer, body: CreateCompanyInput, options: { session?: ClientSession; leadId?: Types.ObjectId; audit?: boolean } = {}): Promise<Types.ObjectId> {
    const ownerId = ownerForCreate(viewer, body.ownerId);
    await assertMembers(tenant, [ownerId], 'body.ownerId');
    const domain = resolveDomain(body.domain, body.website);
    const existing = await this.findByDomain(tenant, domain);
    if (existing) throw new CompanyExistsError(String(existing._id));
    const _id = new Types.ObjectId();
    const run = async (session: ClientSession) => {
      try {
        await CompanyModel.create(
          [
            {
              _id,
              organizationId: tenant.organizationId,
              name: body.name,
              normalizedName: normalizeCompanyName(body.name),
              searchName: body.name.toLowerCase(),
              domain,
              website: body.website ?? null,
              industry: body.industry ?? null,
              size: body.size ?? null,
              revenueRange: body.revenueRange ?? null,
              address: body.address ?? {},
              description: body.description ?? null,
              ownerId,
              tags: body.tags ?? [],
              customFields: body.customFields ?? {},
              source: { type: options.leadId ? 'LEAD' : 'MANUAL', leadId: options.leadId ?? null },
              createdBy: viewer.oid,
              updatedBy: viewer.oid,
            },
          ],
          { session },
        );
      } catch (error) {
        if (isDuplicateKey(error)) throw new CompanyExistsError(null);
        throw error;
      }
      await this.activity.record(tenant, { type: 'COMPANY_CREATED', actorId: viewer.oid, primary: { type: 'company', id: _id } }, session);
    };
    if (options.session) await run(options.session);
    else await withTransaction(run);
    if (options.audit !== false) await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.COMPANY_CREATE, resourceType: 'Company', resourceId: _id, metadata: { hasDomain: Boolean(domain) } });
    return _id;
  }

  async update(req: Request, tenant: TenantContext, viewer: CrmViewer, id: string, body: UpdateCompanyInput): Promise<CompanyDto> {
    const changed: string[] = [];
    await withTransaction(async (session) => {
      const company = await this.load(tenant, viewer, id, session);
      if (company.version !== body.version) throw Errors.conflict('The company was changed by someone else. Reload and try again.');
      if (company.status === 'MERGED') throw Errors.conflict('Merged companies cannot be edited');
      if (body.ownerId !== undefined && String(body.ownerId) !== String(company.ownerId)) {
        assertCanAssign(viewer);
        await assertMembers(tenant, [body.ownerId], 'body.ownerId');
        company.ownerId = body.ownerId ? new Types.ObjectId(body.ownerId) : null;
        changed.push('ownerId');
      }
      if (body.name && body.name !== company.name) {
        company.name = body.name;
        company.normalizedName = normalizeCompanyName(body.name);
        company.searchName = body.name.toLowerCase();
        changed.push('name');
      }
      if (body.domain !== undefined || body.website !== undefined) {
        if (body.website !== undefined) company.website = body.website ?? null;
        const domain = resolveDomain(body.domain, body.website ?? company.website ?? undefined);
        if (domain !== company.domain) {
          const other = await this.findByDomain(tenant, domain);
          if (other && !other._id.equals(company._id)) throw new CompanyExistsError(String(other._id));
          company.domain = domain;
          changed.push('domain');
        }
        if (body.website !== undefined) changed.push('website');
      }
      for (const key of ['industry', 'size', 'revenueRange', 'description'] as const) {
        if (body[key] !== undefined && (body[key] ?? null) !== company[key]) {
          (company as unknown as Record<string, unknown>)[key] = body[key] ?? null;
          changed.push(key);
        }
      }
      if (body.address) {
        company.address = { ...company.toObject().address, ...Object.fromEntries(Object.entries(body.address).map(([k, v]) => [k, v ?? null])) };
        changed.push('address');
      }
      if (body.tags) {
        company.tags = body.tags;
        changed.push('tags');
      }
      if (body.customFields) {
        company.customFields = { ...company.customFields, ...body.customFields };
        company.markModified('customFields');
        changed.push('customFields');
      }
      if (body.status && body.status !== company.status) {
        company.status = body.status;
        company.archivedAt = body.status === 'ARCHIVED' ? new Date() : null;
        changed.push('status');
      }
      if (!changed.length) return;
      company.version += 1;
      company.updatedBy = viewer.oid;
      try {
        await company.save({ session });
      } catch (error) {
        if (isDuplicateKey(error)) throw new CompanyExistsError(null);
        throw error;
      }
      await this.activity.record(tenant, { type: changed.includes('ownerId') ? 'RECORD_ASSIGNED' : 'COMPANY_UPDATED', actorId: viewer.oid, primary: { type: 'company', id: company._id }, data: { fields: changed } }, session);
    });
    if (changed.length) await this.ctx.audit.recordFromRequest(req, { action: changed.includes('status') ? AUDIT_ACTIONS.COMPANY_ARCHIVE : AUDIT_ACTIONS.COMPANY_UPDATE, resourceType: 'Company', resourceId: id, metadata: { fields: changed } });
    return this.detail(tenant, viewer, id);
  }

  private filter(tenant: TenantContext, viewer: CrmViewer, q: Partial<CompaniesQuery>) {
    const filter: Record<string, unknown> = { organizationId: tenant.organizationId, status: { $in: q.statuses?.length ? q.statuses : ['ACTIVE'] } };
    if (q.search) {
      const term = escapeRegex(q.search.trim().toLowerCase());
      filter.$or = [{ searchName: { $regex: term } }, { domain: { $regex: term } }];
    }
    if (q.owners?.length) {
      const ids = q.owners.filter((o) => o !== 'unassigned' && o !== 'me').map((o) => new Types.ObjectId(o));
      if (q.owners.includes('me')) ids.push(viewer.oid);
      filter.ownerId = { $in: [...ids, ...(q.owners.includes('unassigned') ? [null] : [])] };
    }
    if (q.industry) filter.industry = q.industry;
    if (q.size) filter.size = q.size;
    return withAccess(filter, ownedAccess(viewer));
  }

  async list(tenant: TenantContext, viewer: CrmViewer, q: CompaniesQuery): Promise<Paginated<CompanyListItemDto>> {
    const filter = this.filter(tenant, viewer, q);
    const sortField = { name: 'searchName', createdAt: 'createdAt', updatedAt: 'updatedAt' }[q.sort];
    const dir = q.order === 'asc' ? 1 : -1;
    const [rows, total] = await Promise.all([
      CompanyModel.find(filter).sort({ [sortField]: dir, _id: dir }).skip((q.page - 1) * q.limit).limit(q.limit).lean<Company[]>(),
      CompanyModel.countDocuments(filter),
    ]);
    const ids = rows.map((r) => r._id);
    const org = tenant.organizationId;
    const [contactCounts, dealCounts, refs] = await Promise.all([
      ContactModel.aggregate<{ _id: Types.ObjectId; n: number }>([{ $match: withAccess({ organizationId: org, companyId: { $in: ids }, status: { $in: ['ACTIVE', 'INACTIVE'] } }, ownedAccess(viewer)) }, { $group: { _id: '$companyId', n: { $sum: 1 } } }]),
      DealModel.aggregate<{ _id: Types.ObjectId; n: number }>([{ $match: withAccess({ organizationId: org, companyId: { $in: ids }, status: 'OPEN', archivedAt: null }, ownedAccess(viewer)) }, { $group: { _id: '$companyId', n: { $sum: 1 } } }]),
      new RefResolver(tenant, viewer).load({ users: rows.map((r) => r.ownerId) }),
    ]);
    const count = (list: Array<{ _id: Types.ObjectId; n: number }>, id: Types.ObjectId) => list.find((x) => x._id.equals(id))?.n ?? 0;
    return paginated(
      rows.map((c) => ({
        id: String(c._id),
        name: c.name,
        domain: c.domain,
        industry: c.industry,
        size: c.size,
        owner: refs.user(c.ownerId),
        status: c.status,
        contacts: count(contactCounts, c._id),
        openDeals: count(dealCounts, c._id),
        tags: c.tags,
        updatedAt: c.updatedAt.toISOString(),
      })),
      q.page,
      q.limit,
      total,
    );
  }

  async detail(tenant: TenantContext, viewer: CrmViewer, id: string): Promise<CompanyDto> {
    const c = (await this.load(tenant, viewer, id)).toObject() as Company;
    const org = tenant.organizationId;
    const access = ownedAccess(viewer);
    const [contacts, contactTotal, deals, dealTotal, dupes] = await Promise.all([
      ContactModel.find(withAccess({ organizationId: org, companyId: c._id, status: { $in: ['ACTIVE', 'INACTIVE'] } }, access), { displayName: 1, jobTitle: 1 }).sort({ searchName: 1 }).limit(100).lean(),
      ContactModel.countDocuments({ organizationId: org, companyId: c._id, status: { $in: ['ACTIVE', 'INACTIVE'] } }),
      DealModel.find(withAccess({ organizationId: org, companyId: c._id, archivedAt: null }, access), { title: 1, status: 1, amountMinor: 1, currency: 1, pipelineId: 1, stageId: 1 }).sort({ updatedAt: -1 }).limit(100).lean(),
      DealModel.countDocuments({ organizationId: org, companyId: c._id, archivedAt: null }),
      c.normalizedName && c.status !== 'MERGED'
        ? CompanyModel.find(withAccess({ organizationId: org, _id: { $ne: c._id }, normalizedName: c.normalizedName, status: { $ne: 'MERGED' } }, access), { name: 1 }).limit(5).lean()
        : [],
    ]);
    const pipelines = deals.length ? await PipelineModel.find({ organizationId: org, _id: { $in: [...new Set(deals.map((d) => String(d.pipelineId)))] } }).lean() : [];
    const stageName = (pid: Types.ObjectId, sid: Types.ObjectId) => pipelines.find((p) => p._id.equals(pid))?.stages.find((s) => s._id.equals(sid))?.name ?? 'Stage';
    const refs = await new RefResolver(tenant, viewer).load({ users: [c.ownerId, ...c.sharedWith], companies: [c.mergedIntoId] });
    return {
      id: String(c._id),
      name: c.name,
      domain: c.domain ?? c.mergedDomain,
      website: c.website,
      industry: c.industry,
      size: c.size,
      revenueRange: c.revenueRange,
      address: { line1: c.address?.line1 ?? null, line2: c.address?.line2 ?? null, city: c.address?.city ?? null, region: c.address?.region ?? null, postalCode: c.address?.postalCode ?? null, country: c.address?.country ?? null },
      description: c.description,
      owner: refs.user(c.ownerId),
      sharedWith: c.sharedWith.map((u) => refs.user(u)!).filter(Boolean),
      status: c.status,
      tags: c.tags,
      customFields: c.customFields ?? {},
      source: { type: c.source.type, leadId: c.source.leadId ? String(c.source.leadId) : null },
      contacts: contacts.map((x) => ({ id: String(x._id), displayName: x.displayName, jobTitle: x.jobTitle })),
      hiddenContacts: Math.max(0, contactTotal - contacts.length),
      deals: deals.map((d) => ({ id: String(d._id), title: d.title, status: d.status, stage: stageName(d.pipelineId, d.stageId), amount: money(d.amountMinor, d.currency) })),
      hiddenDeals: Math.max(0, dealTotal - deals.length),
      mergedInto: refs.company(c.mergedIntoId),
      possibleDuplicates: dupes.map((d) => ({ id: String(d._id), name: d.name, reason: 'Same name' })),
      createdAt: c.createdAt.toISOString(),
      updatedAt: c.updatedAt.toISOString(),
      version: c.version,
    };
  }

  /** Merges `sourceId` into `targetId` and re-points contacts, deals, tasks, meetings and notes. */
  async merge(req: Request, tenant: TenantContext, viewer: CrmViewer, targetId: string, body: { sourceId: string; version: number }): Promise<CompanyDto> {
    if (targetId === body.sourceId) throw Errors.validation([{ path: 'body.sourceId', message: 'A company cannot be merged into itself' }]);
    await withTransaction(async (session) => {
      const target = await this.load(tenant, viewer, targetId, session);
      const source = await this.load(tenant, viewer, body.sourceId, session);
      if (target.version !== body.version) throw Errors.conflict('The company was changed by someone else. Reload and try again.');
      if (target.status === 'MERGED' || source.status === 'MERGED') throw Errors.conflict('Merged companies cannot be merged again');
      const org = tenant.organizationId;
      const s = source.toObject() as Company;
      source.status = 'MERGED';
      source.mergedIntoId = target._id;
      source.mergedDomain = source.domain;
      source.domain = null;
      source.version += 1;
      await source.save({ session });
      for (const key of ['website', 'industry', 'size', 'revenueRange', 'description'] as const) {
        if (!target[key] && s[key]) (target as unknown as Record<string, unknown>)[key] = s[key];
      }
      if (!target.domain && s.domain) target.domain = s.domain;
      target.tags = [...new Set([...target.tags, ...s.tags])];
      target.sharedWith = [...new Set([...target.sharedWith, ...s.sharedWith].map(String))].map((x) => new Types.ObjectId(x));
      target.version += 1;
      target.updatedBy = viewer.oid;
      await target.save({ session });
      for (const model of [ContactModel, DealModel, TaskModel] as const) {
        await (model as unknown as typeof ContactModel).updateMany({ organizationId: org, companyId: source._id }, { $set: { companyId: target._id } }).session(session);
      }
      await MeetingModel.updateMany({ organizationId: org, companyId: source._id }, { $set: { companyId: target._id } }).session(session);
      await NoteModel.updateMany({ organizationId: org, links: { $elemMatch: { type: 'company', id: source._id } } }, { $set: { 'links.$[l].id': target._id } }, { arrayFilters: [{ 'l.type': 'company', 'l.id': source._id }], session });
      await this.activity.record(tenant, { type: 'COMPANIES_MERGED', actorId: viewer.oid, primary: { type: 'company', id: target._id }, links: [{ type: 'company', id: source._id }] }, session);
    });
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.COMPANY_MERGE, resourceType: 'Company', resourceId: targetId, metadata: { mergedId: body.sourceId } });
    return this.detail(tenant, viewer, targetId);
  }

  async export(req: Request, tenant: TenantContext, viewer: CrmViewer, q: Partial<CompaniesQuery>) {
    const rows = await CompanyModel.find(this.filter(tenant, viewer, q)).sort({ searchName: 1 }).limit(10_000).lean<Company[]>();
    const refs = await new RefResolver(tenant, viewer).load({ users: rows.map((r) => r.ownerId) });
    const csv = toCsv(
      ['Company ID', 'Name', 'Domain', 'Website', 'Industry', 'Size', 'Revenue range', 'Country', 'Owner', 'Status', 'Tags', 'Created'],
      rows.map((c) => [String(c._id), c.name, c.domain, c.website, c.industry, c.size, c.revenueRange, c.address?.country, refs.user(c.ownerId)?.name, c.status, c.tags.join('; '), c.createdAt.toISOString()]),
    );
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.CRM_EXPORT, resourceType: 'Company', metadata: { type: 'companies', rows: rows.length } });
    return { filename: `companies_${new Date().toISOString().slice(0, 10)}.csv`, csv };
  }
}
