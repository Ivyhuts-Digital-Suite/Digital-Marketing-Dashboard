import { Types } from 'mongoose';
import type { CrmRecordType } from '@mp/shared';
import { Errors } from '../../lib/errors';
import type { TenantScope } from '../../lib/mongoose/tenant-repository';
import { OrganizationMemberModel } from '../members/member.model';
import { UserModel } from '../users/user.model';
import { LeadModel } from '../leads/models/lead.model';
import { ownedAccess, withAccess, type CrmViewer } from './access';
import { CompanyModel } from './models/company.model';
import { ContactModel } from './models/contact.model';
import { DealModel } from './models/deal.model';

/**
 * Reference validation and batch name resolution. A referenced record must belong to the
 * organization AND be visible to the member making the link, so links can never be used to
 * reach records outside a member's scope.
 */
const oid = (id: string | Types.ObjectId) => (id instanceof Types.ObjectId ? id : new Types.ObjectId(id));

const MODELS = { contact: ContactModel, company: CompanyModel, deal: DealModel, lead: LeadModel } as const;
const LABELS: Record<CrmRecordType, string> = { contact: 'Contact', company: 'Company', deal: 'Deal', lead: 'Lead' };

/** Throws 404 (never 403) when the record is missing, in another organization, or not visible. */
export async function assertVisible(scope: TenantScope, viewer: CrmViewer, type: CrmRecordType, id: string | Types.ObjectId, path = 'id'): Promise<Types.ObjectId> {
  if (!Types.ObjectId.isValid(String(id))) throw Errors.validation([{ path, message: 'Invalid identifier' }]);
  const model = MODELS[type] as unknown as typeof ContactModel;
  const exists = await model.exists(withAccess({ _id: oid(id), organizationId: scope.organizationId }, ownedAccess(viewer)) as never);
  if (!exists) throw Errors.notFound(LABELS[type]);
  return oid(id);
}

export async function assertVisibleMany(scope: TenantScope, viewer: CrmViewer, type: CrmRecordType, ids: Array<string | Types.ObjectId>, path: string): Promise<Types.ObjectId[]> {
  const unique = [...new Set(ids.map(String))].map(oid);
  if (!unique.length) return [];
  const model = MODELS[type] as unknown as typeof ContactModel;
  const count = await model.countDocuments(withAccess({ _id: { $in: unique }, organizationId: scope.organizationId }, ownedAccess(viewer)) as never);
  if (count !== unique.length) throw Errors.validation([{ path, message: `One or more ${LABELS[type].toLowerCase()}s were not found` }]);
  return unique;
}

/** Owners / assignees / attendees must be active members of the organization. */
export async function assertMembers(scope: TenantScope, userIds: Array<string | Types.ObjectId | null | undefined>, path: string): Promise<void> {
  const ids = [...new Set(userIds.filter(Boolean).map(String))];
  if (!ids.length) return;
  const count = await OrganizationMemberModel.countDocuments({ organizationId: scope.organizationId, userId: { $in: ids.map(oid) }, status: 'ACTIVE' });
  if (count !== ids.length) throw Errors.validation([{ path, message: 'Must be an active member of this organization' }]);
}

export interface UserRef {
  id: string;
  name: string;
}

export interface RecordRef {
  id: string;
  /** Null when the member cannot see the record (contacts / deals). */
  name: string | null;
  accessible: boolean;
}

/**
 * Batch name resolution for DTOs (one query per collection, no N+1). Contacts and deals the
 * viewer cannot see are returned as restricted references without names; company names are
 * shown on visible records because they identify the business, not a person.
 */
export class RefResolver {
  private users = new Map<string, string>();
  private contacts = new Map<string, { name: string; accessible: boolean }>();
  private companies = new Map<string, { name: string; accessible: boolean }>();
  private deals = new Map<string, { name: string; accessible: boolean }>();

  constructor(
    private readonly scope: TenantScope,
    private readonly viewer: CrmViewer,
  ) {}

  async load(ids: { users?: unknown[]; contacts?: unknown[]; companies?: unknown[]; deals?: unknown[] }): Promise<this> {
    const norm = (list?: unknown[]) => [...new Set((list ?? []).filter(Boolean).map(String))].filter((id) => Types.ObjectId.isValid(id)).map(oid);
    const org = this.scope.organizationId;
    const access = ownedAccess(this.viewer);
    const [users, contacts, visibleContacts, companies, visibleCompanies, deals, visibleDeals] = await Promise.all([
      norm(ids.users).length ? UserModel.find({ _id: { $in: norm(ids.users) } }, { name: 1 }).lean() : [],
      norm(ids.contacts).length ? ContactModel.find({ organizationId: org, _id: { $in: norm(ids.contacts) } }, { displayName: 1 }).lean() : [],
      norm(ids.contacts).length ? ContactModel.find(withAccess({ organizationId: org, _id: { $in: norm(ids.contacts) } }, access), { _id: 1 }).lean() : [],
      norm(ids.companies).length ? CompanyModel.find({ organizationId: org, _id: { $in: norm(ids.companies) } }, { name: 1 }).lean() : [],
      norm(ids.companies).length ? CompanyModel.find(withAccess({ organizationId: org, _id: { $in: norm(ids.companies) } }, access), { _id: 1 }).lean() : [],
      norm(ids.deals).length ? DealModel.find({ organizationId: org, _id: { $in: norm(ids.deals) } }, { title: 1 }).lean() : [],
      norm(ids.deals).length ? DealModel.find(withAccess({ organizationId: org, _id: { $in: norm(ids.deals) } }, access), { _id: 1 }).lean() : [],
    ]);
    for (const u of users) this.users.set(String(u._id), u.name);
    const vc = new Set(visibleContacts.map((c) => String(c._id)));
    for (const c of contacts) this.contacts.set(String(c._id), { name: c.displayName, accessible: vc.has(String(c._id)) });
    const vco = new Set(visibleCompanies.map((c) => String(c._id)));
    for (const c of companies) this.companies.set(String(c._id), { name: c.name, accessible: vco.has(String(c._id)) });
    const vd = new Set(visibleDeals.map((d) => String(d._id)));
    for (const d of deals) this.deals.set(String(d._id), { name: d.title, accessible: vd.has(String(d._id)) });
    return this;
  }

  user(id: unknown): UserRef | null {
    if (!id) return null;
    return { id: String(id), name: this.users.get(String(id)) ?? 'Former member' };
  }

  contact(id: unknown): RecordRef | null {
    if (!id) return null;
    const c = this.contacts.get(String(id));
    if (!c) return null;
    return { id: String(id), name: c.accessible ? c.name : null, accessible: c.accessible };
  }

  company(id: unknown): RecordRef | null {
    if (!id) return null;
    const c = this.companies.get(String(id));
    if (!c) return null;
    return { id: String(id), name: c.name, accessible: c.accessible };
  }

  deal(id: unknown): RecordRef | null {
    if (!id) return null;
    const d = this.deals.get(String(id));
    if (!d) return null;
    return { id: String(id), name: d.accessible ? d.name : null, accessible: d.accessible };
  }
}
