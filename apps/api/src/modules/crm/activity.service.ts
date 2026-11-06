import { Types, type ClientSession } from 'mongoose';
import type { CrmActivityType, CrmRecordType } from '@mp/shared';
import type { TimelineItemDto } from '@mp/types';
import type { TenantScope } from '../../lib/mongoose/tenant-repository';
import { LeadModel } from '../leads/models/lead.model';
import { ownedAccess, withAccess, type CrmViewer } from './access';
import { CrmActivityModel, type CrmActivity } from './models/activity.model';
import { CompanyModel } from './models/company.model';
import { ContactModel } from './models/contact.model';
import { DealModel } from './models/deal.model';
import { NoteModel, type Note } from './models/work.models';
import { RefResolver } from './references';

type Link = { type: CrmRecordType; id: Types.ObjectId | string };


const toLink = (l: Link) => ({ type: l.type, id: new Types.ObjectId(String(l.id)) });

/** Writes and reads the CRM timeline (system activity + notes). */
export class CrmActivityService {
  async record(
    scope: TenantScope,
    entry: { type: CrmActivityType; actorId: Types.ObjectId | string | null; primary: Link; links?: Link[]; data?: Record<string, unknown>; occurredAt?: Date },
    session?: ClientSession,
  ): Promise<void> {
    const primary = toLink(entry.primary);
    const links = [primary, ...(entry.links ?? []).filter(Boolean).map(toLink)].filter((l, i, all) => all.findIndex((x) => x.type === l.type && x.id.equals(l.id)) === i);
    await CrmActivityModel.create(
      [
        {
          organizationId: scope.organizationId,
          type: entry.type,
          actorId: entry.actorId ? new Types.ObjectId(String(entry.actorId)) : null,
          occurredAt: entry.occurredAt ?? new Date(),
          primary,
          links,
          data: entry.data ?? {},
        },
      ],
      session ? { session } : {},
    );
    // Contacts track their last activity (used by retention); a cheap, best-effort update.
    const contactIds = links.filter((l) => l.type === 'contact').map((l) => l.id);
    if (contactIds.length) {
      await ContactModel.updateMany({ organizationId: scope.organizationId, _id: { $in: contactIds } }, { $set: { lastActivityAt: new Date() } }, session ? { session } : {});
    }
  }

  /**
   * Chronological history of one record. Entries whose primary record the viewer cannot see
   * are left out, so the timeline of a visible contact never reveals a hidden deal.
   */
  async timeline(scope: TenantScope, viewer: CrmViewer, recordType: CrmRecordType, recordId: Types.ObjectId, options: { before?: Date; limit: number }): Promise<TimelineItemDto[]> {
    const org = scope.organizationId;
    const linkMatch = { 'links.type': recordType, 'links.id': recordId };
    const time = options.before ? { $lt: options.before } : undefined;
    const [activities, notes] = await Promise.all([
      CrmActivityModel.find({ organizationId: org, ...linkMatch, ...(time && { occurredAt: time }) }).sort({ occurredAt: -1 }).limit(options.limit * 2).lean<CrmActivity[]>(),
      NoteModel.find({ organizationId: org, ...linkMatch, ...(time && { createdAt: time }), $or: [{ visibility: 'RECORD' }, { authorId: viewer.oid }] })
        .sort({ createdAt: -1 })
        .limit(options.limit)
        .lean<Note[]>(),
    ]);
    const visible = await this.visiblePrimaries(scope, viewer, activities.map((a) => a.primary));
    const filtered = activities.filter((a) => visible.has(`${a.primary.type}:${a.primary.id}`));
    const refs = await new RefResolver(scope, viewer).load({ users: [...filtered.map((a) => a.actorId), ...notes.map((n) => n.authorId)] });
    const items: TimelineItemDto[] = [
      ...filtered.map((a) => ({ id: String(a._id), kind: 'activity' as const, type: a.type, occurredAt: a.occurredAt.toISOString(), actor: refs.user(a.actorId), data: a.data ?? {}, note: null })),
      ...notes.map((n) => ({
        id: String(n._id),
        kind: 'note' as const,
        type: 'NOTE' as const,
        occurredAt: n.createdAt.toISOString(),
        actor: refs.user(n.authorId),
        data: {},
        note: { content: n.content, visibility: n.visibility, editedAt: n.editedAt?.toISOString() ?? null, version: n.version, canEdit: n.authorId.equals(viewer.oid) },
      })),
    ];
    return items.sort((a, b) => b.occurredAt.localeCompare(a.occurredAt)).slice(0, options.limit);
  }

  /** Which primary records (by "type:id") the viewer can see — one query per type. */
  async visiblePrimaries(scope: TenantScope, viewer: CrmViewer, primaries: Link[]): Promise<Set<string>> {
    const out = new Set<string>();
    const byType = new Map<string, Types.ObjectId[]>();
    for (const p of primaries) byType.set(p.type, [...(byType.get(p.type) ?? []), new Types.ObjectId(String(p.id))]);
    const org = scope.organizationId;
    const models = { contact: ContactModel, company: CompanyModel, deal: DealModel, lead: LeadModel } as const;
    await Promise.all(
      [...byType.entries()].map(async ([type, ids]) => {
        const model = models[type as keyof typeof models] as unknown as typeof ContactModel;
        const rows = await model.find(withAccess({ organizationId: org, _id: { $in: ids } }, ownedAccess(viewer)) as never, { _id: 1 }).lean();
        for (const r of rows) out.add(`${type}:${r._id}`);
      }),
    );
    return out;
  }
}

