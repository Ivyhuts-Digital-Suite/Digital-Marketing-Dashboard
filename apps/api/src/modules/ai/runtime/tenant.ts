import { Types } from 'mongoose';
import { currencyExponent, GRANTABLE_PERMISSIONS, PERMISSIONS, resolvePermissions, type CrmScope, type Permission } from '@mp/shared';
import type { TenantContext } from '../../../middleware/organization-context';
import { crmViewer, type CrmViewer } from '../../crm/access';
import { OrganizationMemberModel } from '../../members/member.model';
import { OrganizationModel } from '../../organizations/organization.model';
import { UserModel } from '../../users/user.model';
import { AiProviderError } from '../providers/types';

/** The authenticated server context an agent acts within. The AI never chooses it. */
export interface AiActor {
  tenant: TenantContext;
  viewer: CrmViewer;
  userId: Types.ObjectId | null;
}

export const has = (tenant: TenantContext, p: Permission) => tenant.permissions.includes(p);

/**
 * Rebuilds a member's tenant context for background work from the CURRENT membership, so a
 * role change or removal after a task was queued is honoured when the task runs.
 */
export async function actorForUser(organizationId: Types.ObjectId, userId: Types.ObjectId): Promise<AiActor> {
  const [organization, membership, user] = await Promise.all([
    OrganizationModel.findOne({ _id: organizationId, status: 'ACTIVE' }).lean(),
    OrganizationMemberModel.findOne({ organizationId, userId, status: 'ACTIVE' }).lean(),
    UserModel.findById(userId, { platformRole: 1 }).lean(),
  ]);
  if (!organization || (!membership && user?.platformRole !== 'SUPER_ADMIN')) throw new AiProviderError('PERMISSION', 'The requesting member no longer has access to this organization');
  const tenant: TenantContext = {
    organizationId,
    organization,
    membership,
    role: membership?.role ?? 'ORGANIZATION_OWNER',
    permissions: resolvePermissions(membership?.role ?? null, user?.platformRole ?? 'USER'),
    isSupportAccess: !membership,
  };
  return { tenant, viewer: crmViewer(tenant, userId), userId };
}

/** System actor for scheduled organization-wide refreshes (aggregates only, never shown to members without access). */
export async function systemActor(organizationId: Types.ObjectId): Promise<AiActor> {
  const organization = await OrganizationModel.findOne({ _id: organizationId, status: 'ACTIVE' }).lean();
  if (!organization) throw new AiProviderError('PERMISSION', 'Organization not found or inactive');
  const tenant: TenantContext = { organizationId, organization, membership: null, role: 'ORGANIZATION_OWNER', permissions: GRANTABLE_PERMISSIONS, isSupportAccess: false };
  const oid = new Types.ObjectId('000000000000000000000000');
  return { tenant, viewer: { userId: String(oid), oid, all: true, canAssign: false }, userId: null };
}

/** CRM scope of data an actor's context can contain. */
export function crmScopeOf(actor: AiActor): CrmScope {
  const crm = has(actor.tenant, PERMISSIONS.DEALS_READ) || has(actor.tenant, PERMISSIONS.LEADS_READ);
  if (!crm) return 'NONE';
  return actor.viewer.all ? 'ORG' : 'OWN';
}

/**
 * Visibility of stored AI documents. Documents built from organization-wide CRM data are shown
 * only to members with org-wide CRM access; documents built from one member's own records only
 * to that member; documents without CRM data to every member with `ai:read`.
 */
export function documentAccess(viewer: CrmViewer): Record<string, unknown> {
  if (viewer.all) return {};
  return { $or: [{ crmScope: 'NONE' }, { crmScope: 'OWN', createdBy: viewer.oid }] };
}

/** Exact decimal string from integer micros for a currency (e.g. 12_345_678 USD → "12.35"). */
export function formatMicros(micros: number, currency: string): string {
  const exp = currencyExponent(currency);
  const value = micros / 1_000_000;
  return value.toFixed(exp);
}
