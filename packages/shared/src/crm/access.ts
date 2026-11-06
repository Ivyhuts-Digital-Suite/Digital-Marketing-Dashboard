/**
 * Record-level visibility. Members whose role grants `crm:access_all` see every CRM record of
 * the organization; everyone else sees only records they own or that were explicitly shared
 * with them (tasks: assigned or created; meetings: organizer or attendee). The API applies
 * the same rule as a database filter, so inaccessible records cannot be fetched by ID.
 */
export interface Viewer {
  userId: string;
  /** True when the member holds `crm:access_all`. */
  all: boolean;
}

export interface OwnedRecord {
  ownerId?: string | null;
  sharedWith?: readonly string[] | null;
}

export function canSeeOwned(viewer: Viewer, record: OwnedRecord): boolean {
  if (viewer.all) return true;
  return record.ownerId === viewer.userId || Boolean(record.sharedWith?.includes(viewer.userId));
}

export function canSeeTask(viewer: Viewer, task: { assignedTo?: string | null; createdBy?: string | null }): boolean {
  return viewer.all || task.assignedTo === viewer.userId || task.createdBy === viewer.userId;
}

export function canSeeMeeting(viewer: Viewer, meeting: { organizerId?: string | null; attendeeUserIds?: readonly string[] | null }): boolean {
  return viewer.all || meeting.organizerId === viewer.userId || Boolean(meeting.attendeeUserIds?.includes(viewer.userId));
}

/**
 * Retention: a contact is eligible for archival when it has been inactive for the policy's
 * months and has no open deal. Active deals and financial history are never touched.
 */
export function isArchivable(contact: { status: string; lastActivityAt: string; openDeals: number }, policy: { inactiveMonths: number | null }, now: Date): boolean {
  if (!policy.inactiveMonths || contact.status !== 'ACTIVE' || contact.openDeals > 0) return false;
  const cutoff = new Date(now);
  cutoff.setUTCMonth(cutoff.getUTCMonth() - policy.inactiveMonths);
  return new Date(contact.lastActivityAt) < cutoff;
}

export function isAnonymizable(contact: { status: string; archivedAt: string | null; openDeals: number }, policy: { anonymizeAfterMonths: number | null }, now: Date): boolean {
  if (!policy.anonymizeAfterMonths || contact.status !== 'ARCHIVED' || !contact.archivedAt || contact.openDeals > 0) return false;
  const cutoff = new Date(now);
  cutoff.setUTCMonth(cutoff.getUTCMonth() - policy.anonymizeAfterMonths);
  return new Date(contact.archivedAt) < cutoff;
}
