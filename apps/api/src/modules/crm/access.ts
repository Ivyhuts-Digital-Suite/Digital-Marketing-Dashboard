import { Types } from 'mongoose';
import { PERMISSIONS, type Viewer } from '@mp/shared';
import { Errors } from '../../lib/errors';
import type { TenantContext } from '../../middleware/organization-context';

/**
 * Server-side record-level access. Every CRM query combines its filter with the viewer's
 * access filter, so records outside a member's scope behave exactly like missing records
 * (404), whether listed, fetched by ID, updated or linked.
 */
export interface CrmViewer extends Viewer {
  oid: Types.ObjectId;
  canAssign: boolean;
}

export function crmViewer(tenant: TenantContext, user: string | Types.ObjectId): CrmViewer {
  const userId = String(user);
  return {
    userId,
    oid: new Types.ObjectId(userId),
    all: tenant.permissions.includes(PERMISSIONS.CRM_ACCESS_ALL),
    canAssign: tenant.permissions.includes(PERMISSIONS.CRM_ASSIGN),
  };
}

type Filter = Record<string, unknown>;

/** Owned / shared records (leads, contacts, companies, deals). */
export function ownedAccess(viewer: CrmViewer): Filter {
  return viewer.all ? {} : { $or: [{ ownerId: viewer.oid }, { sharedWith: viewer.oid }] };
}

export function taskAccess(viewer: CrmViewer): Filter {
  return viewer.all ? {} : { $or: [{ assignedTo: viewer.oid }, { createdBy: viewer.oid }] };
}

export function meetingAccess(viewer: CrmViewer): Filter {
  return viewer.all ? {} : { $or: [{ organizerId: viewer.oid }, { attendeeUserIds: viewer.oid }] };
}

/** Combines a query filter with an access filter without clobbering either `$or`. */
export function withAccess(filter: Filter, access: Filter): Filter {
  if (!Object.keys(access).length) return filter;
  return { ...filter, $and: [...((filter.$and as Filter[] | undefined) ?? []), access] };
}

/**
 * Owner on create: members without `crm:assign` always own what they create; with it, any
 * active member may be chosen (validated by the caller).
 */
export function ownerForCreate(viewer: CrmViewer, requested: string | null | undefined): Types.ObjectId | null {
  if (requested === undefined) return viewer.oid;
  if (!viewer.canAssign) {
    if (requested !== viewer.userId) throw Errors.forbidden('You can only create records you own. Ask a manager to assign them to someone else.');
    return viewer.oid;
  }
  return requested === null ? null : new Types.ObjectId(requested);
}

/** Changing owners or sharing needs `crm:assign`. */
export function assertCanAssign(viewer: CrmViewer) {
  if (!viewer.canAssign) throw Errors.forbidden('Changing the owner or sharing of a record requires the assign permission');
}
