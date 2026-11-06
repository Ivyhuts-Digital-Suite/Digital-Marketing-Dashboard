import type { Request } from 'express';
import { Types } from 'mongoose';
import { AUDIT_ACTIONS, todayIn, type CrmRecordType } from '@mp/shared';
import type { CrmNotificationDto, MeetingDto, Paginated, TaskDto, TimelineItemDto } from '@mp/types';
import type { CreateMeetingInput, CreateNoteInput, CreateTaskInput, MeetingsQuery, TasksQuery, UpdateMeetingInput, UpdateTaskInput } from '@mp/validators';
import type { AppContext } from '../../app-context';
import type { Logger } from '../../lib/logger';
import { Errors } from '../../lib/errors';
import type { TenantContext } from '../../middleware/organization-context';
import { endOfDayIn, startOfDayIn } from '../leads/zoned-time';
import { meetingAccess, taskAccess, withAccess, type CrmViewer } from './access';
import { CrmActivityService } from './activity.service';
import { iso, paginated } from './dto';
import { CrmNotificationModel, type CrmNotification } from './models/activity.model';
import { MeetingModel, NoteModel, TaskModel, type Meeting, type Note, type Task } from './models/work.models';
import { assertMembers, assertVisible, assertVisibleMany, RefResolver } from './references';

type Related = { contactId?: string | null | undefined; companyId?: string | null | undefined; dealId?: string | null | undefined; leadId?: string | null | undefined };
const RELATED: Array<[keyof Related, CrmRecordType]> = [
  ['contactId', 'contact'],
  ['companyId', 'company'],
  ['dealId', 'deal'],
  ['leadId', 'lead'],
];
const PRIORITY_ORDER = { URGENT: 0, HIGH: 1, NORMAL: 2, LOW: 3 } as const;
const toId = (v: string | null | undefined) => (v ? new Types.ObjectId(v) : null);
const conflict = () => Errors.conflict('The record was changed by someone else. Reload and try again.');

/** Tasks, meetings, notes, the timeline endpoint and in-app task reminders. */
export class WorkService {
  readonly activity = new CrmActivityService();

  constructor(private readonly ctx: AppContext) {}

  /** Linked records must be visible to the member (a hidden record behaves as missing). */
  private async assertRelated(tenant: TenantContext, viewer: CrmViewer, body: Related) {
    for (const [key, type] of RELATED) {
      const id = body[key];
      if (id) await assertVisible(tenant, viewer, type, id, `body.${key}`);
    }
  }

  private relatedLinks(r: { contactId?: Types.ObjectId | null; companyId?: Types.ObjectId | null; dealId?: Types.ObjectId | null; leadId?: Types.ObjectId | null }) {
    return RELATED.flatMap(([key, type]) => (r[key] ? [{ type, id: r[key] as Types.ObjectId }] : []));
  }

  // ── Tasks ─────────────────────────────────────────────────────────────────

  private async taskDtos(tenant: TenantContext, viewer: CrmViewer, tasks: Task[]): Promise<TaskDto[]> {
    const refs = await new RefResolver(tenant, viewer).load({
      users: tasks.flatMap((t) => [t.assignedTo, t.createdBy]),
      contacts: tasks.map((t) => t.contactId),
      companies: tasks.map((t) => t.companyId),
      deals: tasks.map((t) => t.dealId),
    });
    const now = Date.now();
    return tasks.map((t) => ({
      id: String(t._id),
      title: t.title,
      description: t.description,
      type: t.type,
      contact: refs.contact(t.contactId),
      company: refs.company(t.companyId),
      deal: refs.deal(t.dealId),
      lead: t.leadId ? { id: String(t.leadId) } : null,
      assignedTo: refs.user(t.assignedTo),
      createdBy: refs.user(t.createdBy),
      dueAt: iso(t.dueAt),
      timezone: t.timezone,
      priority: t.priority,
      status: t.status,
      overdue: Boolean(t.dueAt && t.dueAt.getTime() < now && (t.status === 'OPEN' || t.status === 'IN_PROGRESS')),
      completedAt: iso(t.completedAt),
      reminderAt: iso(t.reminderAt),
      notes: t.notes,
      version: t.version,
      createdAt: t.createdAt.toISOString(),
    }));
  }

  private async loadTask(tenant: TenantContext, viewer: CrmViewer, id: string) {
    const task = await TaskModel.findOne(withAccess({ _id: new Types.ObjectId(id), organizationId: tenant.organizationId }, taskAccess(viewer))).lean<Task>();
    if (!task) throw Errors.notFound('Task');
    return task;
  }

  /** Members without `crm:assign` create and keep tasks for themselves. */
  private assignee(viewer: CrmViewer, requested: string | undefined, current?: Types.ObjectId) {
    if (!requested) return current ?? viewer.oid;
    if (current && current.equals(requested)) return current;
    if (!viewer.canAssign && requested !== viewer.userId) throw Errors.forbidden('Assigning tasks to other members requires the assign permission');
    return new Types.ObjectId(requested);
  }

  async createTask(req: Request, tenant: TenantContext, viewer: CrmViewer, body: CreateTaskInput): Promise<TaskDto> {
    const assignedTo = this.assignee(viewer, body.assignedTo);
    await assertMembers(tenant, [assignedTo], 'body.assignedTo');
    await this.assertRelated(tenant, viewer, body);
    const [task] = await TaskModel.create([
      {
        organizationId: tenant.organizationId,
        title: body.title,
        description: body.description ?? null,
        type: body.type,
        contactId: toId(body.contactId),
        companyId: toId(body.companyId),
        dealId: toId(body.dealId),
        leadId: toId(body.leadId),
        assignedTo,
        createdBy: viewer.oid,
        dueAt: body.dueAt ? new Date(body.dueAt) : null,
        timezone: body.timezone ?? tenant.organization.timezone ?? 'UTC',
        priority: body.priority,
        reminderAt: body.reminderAt ? new Date(body.reminderAt) : null,
        notes: body.notes ?? null,
      },
    ]);
    const taskLinks = this.relatedLinks(task!);
    if (taskLinks.length) await this.activity.record(tenant, { type: 'TASK_CREATED', actorId: viewer.oid, primary: taskLinks[0]!, links: taskLinks, data: { taskId: String(task!._id), title: task!.title, type: task!.type } });
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.TASK_CREATE, resourceType: 'Task', resourceId: task!._id, metadata: { type: body.type, assignedToSelf: assignedTo.equals(viewer.oid), linked: this.relatedLinks(task!).map((l) => l.type) } });
    return (await this.taskDtos(tenant, viewer, [task!.toObject()]))[0]!;
  }

  async updateTask(req: Request, tenant: TenantContext, viewer: CrmViewer, id: string, body: UpdateTaskInput): Promise<TaskDto> {
    const task = await this.loadTask(tenant, viewer, id);
    const set: Record<string, unknown> = {};
    const changed: string[] = [];
    const assign = (field: string, value: unknown) => {
      set[field] = value;
      changed.push(field);
    };
    if (body.title !== undefined && body.title !== task.title) assign('title', body.title);
    if (body.description !== undefined) assign('description', body.description ?? null);
    if (body.type !== undefined && body.type !== task.type) assign('type', body.type);
    if (body.priority !== undefined && body.priority !== task.priority) assign('priority', body.priority);
    if (body.notes !== undefined) assign('notes', body.notes ?? null);
    if (body.timezone !== undefined) assign('timezone', body.timezone);
    if (body.dueAt !== undefined) assign('dueAt', body.dueAt ? new Date(body.dueAt) : null);
    if (body.reminderAt !== undefined) {
      assign('reminderAt', body.reminderAt ? new Date(body.reminderAt) : null);
      set.reminderSentAt = null;
    }
    const relatedChanges: Related = {};
    for (const [key] of RELATED) {
      if (body[key] !== undefined && String(body[key] ?? null) !== String(task[key] ?? null)) {
        relatedChanges[key] = body[key];
        assign(key, toId(body[key]));
      }
    }
    await this.assertRelated(tenant, viewer, relatedChanges);
    let reassigned = false;
    if (body.assignedTo && !task.assignedTo.equals(body.assignedTo)) {
      const next = this.assignee(viewer, body.assignedTo, task.assignedTo);
      await assertMembers(tenant, [next], 'body.assignedTo');
      assign('assignedTo', next);
      reassigned = true;
    }
    let completed = false;
    if (body.status !== undefined && body.status !== task.status) {
      assign('status', body.status);
      completed = body.status === 'COMPLETED';
      set.completedAt = completed ? new Date() : null;
    }
    if (!changed.length) return (await this.taskDtos(tenant, viewer, [task]))[0]!;
    const result = await TaskModel.updateOne({ _id: task._id, organizationId: tenant.organizationId, version: body.version }, { $set: set, $inc: { version: 1 } });
    if (result.matchedCount !== 1) throw conflict();
    const links = this.relatedLinks({ ...task, ...set } as Task);
    if (completed && links.length) await this.activity.record(tenant, { type: 'TASK_COMPLETED', actorId: viewer.oid, primary: links[0]!, links, data: { taskId: id, title: (set.title as string) ?? task.title } });
    if (reassigned && links.length) await this.activity.record(tenant, { type: 'TASK_REASSIGNED', actorId: viewer.oid, primary: links[0]!, links, data: { taskId: id, title: task.title } });
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.TASK_UPDATE, resourceType: 'Task', resourceId: id, metadata: { fields: changed, ...(body.status && { status: body.status }) } });
    return (await this.taskDtos(tenant, viewer, [await this.loadTask(tenant, viewer, id)]))[0]!;
  }

  async listTasks(tenant: TenantContext, viewer: CrmViewer, q: TasksQuery): Promise<Paginated<TaskDto>> {
    const filter: Record<string, unknown> = { organizationId: tenant.organizationId };
    if (q.statuses?.length) filter.status = { $in: q.statuses };
    if (q.priorities?.length) filter.priority = { $in: q.priorities };
    if (q.assignees?.length) {
      const ids = q.assignees.filter((a) => a !== 'me' && a !== 'unassigned').map((a) => new Types.ObjectId(a));
      if (q.assignees.includes('me')) ids.push(viewer.oid);
      filter.assignedTo = { $in: ids };
    }
    if (q.recordType && q.recordId) {
      await assertVisible(tenant, viewer, q.recordType, q.recordId, 'query.recordId');
      filter[`${q.recordType}Id`] = new Types.ObjectId(q.recordId);
    }
    if (q.due) {
      const tz = tenant.organization.timezone || 'UTC';
      const today = todayIn(tz);
      const open = { $in: ['OPEN', 'IN_PROGRESS'] };
      if (q.due === 'overdue') Object.assign(filter, { dueAt: { $lt: new Date() }, status: open });
      if (q.due === 'today') Object.assign(filter, { dueAt: { $gte: startOfDayIn(today, tz), $lte: endOfDayIn(today, tz) } });
      if (q.due === 'upcoming') Object.assign(filter, { dueAt: { $gt: endOfDayIn(today, tz) } });
      if (q.due === 'none') filter.dueAt = null;
    }
    const scoped = withAccess(filter, taskAccess(viewer));
    const dir = q.order === 'asc' ? 1 : -1;
    const total = await TaskModel.countDocuments(scoped);
    let tasks: Task[];
    if (q.sort === 'priority') {
      // Priority is an enum; rank it in an aggregation so paging stays correct.
      tasks = await TaskModel.aggregate<Task>([
        { $match: scoped },
        { $addFields: { _rank: { $switch: { branches: Object.entries(PRIORITY_ORDER).map(([k, v]) => ({ case: { $eq: ['$priority', k] }, then: v })), default: 9 } } } },
        { $sort: { _rank: dir, dueAt: 1, _id: 1 } },
        { $skip: (q.page - 1) * q.limit },
        { $limit: q.limit },
      ]);
    } else {
      // Tasks without a due date sort last in ascending order.
      tasks = await TaskModel.aggregate<Task>([
        { $match: scoped },
        { $addFields: { _hasDue: { $cond: [{ $eq: ['$dueAt', null] }, 1, 0] } } },
        { $sort: q.sort === 'dueAt' ? { _hasDue: 1, dueAt: dir, _id: 1 } : { createdAt: dir, _id: 1 } },
        { $skip: (q.page - 1) * q.limit },
        { $limit: q.limit },
      ]);
    }
    return paginated(await this.taskDtos(tenant, viewer, tasks), q.page, q.limit, total);
  }

  /** DTOs for already-loaded, already-scoped tasks (overview). */
  listTasksFrom(tenant: TenantContext, viewer: CrmViewer, tasks: Task[]) {
    return this.taskDtos(tenant, viewer, tasks);
  }

  listMeetingsFrom(tenant: TenantContext, viewer: CrmViewer, meetings: Meeting[]) {
    return this.meetingDtos(tenant, viewer, meetings);
  }

  async taskDetail(tenant: TenantContext, viewer: CrmViewer, id: string) {
    return (await this.taskDtos(tenant, viewer, [await this.loadTask(tenant, viewer, id)]))[0]!;
  }

  // ── Meetings ──────────────────────────────────────────────────────────────

  private async meetingDtos(tenant: TenantContext, viewer: CrmViewer, meetings: Meeting[]): Promise<MeetingDto[]> {
    const refs = await new RefResolver(tenant, viewer).load({
      users: meetings.flatMap((m) => [m.organizerId, ...m.attendeeUserIds]),
      contacts: meetings.flatMap((m) => m.contactIds),
      companies: meetings.map((m) => m.companyId),
      deals: meetings.map((m) => m.dealId),
    });
    return meetings.map((m) => ({
      id: String(m._id),
      title: m.title,
      description: m.description,
      startAt: m.startAt.toISOString(),
      endAt: m.endAt.toISOString(),
      timezone: m.timezone,
      location: m.location,
      meetingUrl: m.meetingUrl,
      organizer: refs.user(m.organizerId),
      attendees: m.attendeeUserIds.map((u) => refs.user(u)!),
      contacts: m.contactIds.map((c) => refs.contact(c)).filter((c): c is NonNullable<typeof c> => Boolean(c)),
      company: refs.company(m.companyId),
      deal: refs.deal(m.dealId),
      status: m.status,
      notes: m.notes,
      outcome: m.outcome,
      version: m.version,
    }));
  }

  private async loadMeeting(tenant: TenantContext, viewer: CrmViewer, id: string) {
    const m = await MeetingModel.findOne(withAccess({ _id: new Types.ObjectId(id), organizationId: tenant.organizationId }, meetingAccess(viewer))).lean<Meeting>();
    if (!m) throw Errors.notFound('Meeting');
    return m;
  }

  private meetingLinks(m: Pick<Meeting, 'contactIds' | 'companyId' | 'dealId' | 'leadId'>) {
    return [...(m.dealId ? [{ type: 'deal' as const, id: m.dealId }] : []), ...m.contactIds.map((id) => ({ type: 'contact' as const, id })), ...(m.companyId ? [{ type: 'company' as const, id: m.companyId }] : []), ...(m.leadId ? [{ type: 'lead' as const, id: m.leadId }] : [])];
  }

  async createMeeting(req: Request, tenant: TenantContext, viewer: CrmViewer, body: CreateMeetingInput): Promise<MeetingDto> {
    const attendees = [...new Set((body.attendeeUserIds ?? []).filter((u) => u !== viewer.userId))].map((u) => new Types.ObjectId(u));
    await assertMembers(tenant, attendees, 'body.attendeeUserIds');
    const contactIds = await assertVisibleMany(tenant, viewer, 'contact', body.contactIds ?? [], 'body.contactIds');
    await this.assertRelated(tenant, viewer, { companyId: body.companyId, dealId: body.dealId, leadId: body.leadId });
    const [m] = await MeetingModel.create([
      {
        organizationId: tenant.organizationId,
        title: body.title,
        description: body.description ?? null,
        startAt: new Date(body.startAt),
        endAt: new Date(body.endAt),
        timezone: body.timezone ?? tenant.organization.timezone ?? 'UTC',
        location: body.location ?? null,
        meetingUrl: body.meetingUrl ?? null,
        organizerId: viewer.oid,
        attendeeUserIds: attendees,
        contactIds,
        companyId: toId(body.companyId),
        dealId: toId(body.dealId),
        leadId: toId(body.leadId),
      },
    ]);
    const links = this.meetingLinks(m!);
    if (links.length) await this.activity.record(tenant, { type: 'MEETING_SCHEDULED', actorId: viewer.oid, primary: links[0]!, links, data: { meetingId: String(m!._id), title: m!.title, startAt: m!.startAt.toISOString() } });
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.MEETING_CREATE, resourceType: 'Meeting', resourceId: m!._id, metadata: { attendees: attendees.length, contacts: contactIds.length } });
    return (await this.meetingDtos(tenant, viewer, [m!.toObject()]))[0]!;
  }

  async updateMeeting(req: Request, tenant: TenantContext, viewer: CrmViewer, id: string, body: UpdateMeetingInput): Promise<MeetingDto> {
    const m = await this.loadMeeting(tenant, viewer, id);
    if (m.status !== 'SCHEDULED' && body.status === undefined && (body.startAt || body.endAt)) throw Errors.conflict('Completed or cancelled meetings cannot be rescheduled');
    const set: Record<string, unknown> = {};
    const changed: string[] = [];
    const assign = (field: string, value: unknown) => {
      set[field] = value;
      changed.push(field);
    };
    for (const key of ['title', 'description', 'location', 'meetingUrl', 'timezone', 'notes', 'outcome'] as const) {
      if (body[key] !== undefined && (body[key] ?? null) !== m[key]) assign(key, body[key] ?? null);
    }
    const startAt = body.startAt ? new Date(body.startAt) : m.startAt;
    const endAt = body.endAt ? new Date(body.endAt) : m.endAt;
    if (endAt <= startAt) throw Errors.validation([{ path: 'body.endAt', message: 'The end must be after the start' }]);
    if (body.startAt) assign('startAt', startAt);
    if (body.endAt) assign('endAt', endAt);
    if (body.attendeeUserIds) {
      const attendees = [...new Set(body.attendeeUserIds.filter((u) => !m.organizerId.equals(u)))].map((u) => new Types.ObjectId(u));
      await assertMembers(tenant, attendees, 'body.attendeeUserIds');
      assign('attendeeUserIds', attendees);
    }
    if (body.contactIds) assign('contactIds', await assertVisibleMany(tenant, viewer, 'contact', body.contactIds, 'body.contactIds'));
    const rel: Related = {};
    for (const key of ['companyId', 'dealId', 'leadId'] as const) {
      if (body[key] !== undefined && String(body[key] ?? null) !== String(m[key] ?? null)) {
        rel[key] = body[key];
        assign(key, toId(body[key]));
      }
    }
    await this.assertRelated(tenant, viewer, rel);
    let statusEvent: 'MEETING_COMPLETED' | 'MEETING_CANCELLED' | null = null;
    if (body.status && body.status !== m.status) {
      assign('status', body.status);
      set.completedAt = body.status === 'COMPLETED' ? new Date() : null;
      set.cancelledAt = body.status === 'CANCELLED' ? new Date() : null;
      statusEvent = body.status === 'COMPLETED' ? 'MEETING_COMPLETED' : body.status === 'CANCELLED' ? 'MEETING_CANCELLED' : null;
    }
    if (!changed.length) return (await this.meetingDtos(tenant, viewer, [m]))[0]!;
    const result = await MeetingModel.updateOne({ _id: m._id, organizationId: tenant.organizationId, version: body.version }, { $set: set, $inc: { version: 1 } });
    if (result.matchedCount !== 1) throw conflict();
    const links = this.meetingLinks({ ...m, ...set } as Meeting);
    if (statusEvent && links.length) await this.activity.record(tenant, { type: statusEvent, actorId: viewer.oid, primary: links[0]!, links, data: { meetingId: id, title: (set.title as string) ?? m.title } });
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.MEETING_UPDATE, resourceType: 'Meeting', resourceId: id, metadata: { fields: changed, ...(body.status && { status: body.status }) } });
    return (await this.meetingDtos(tenant, viewer, [await this.loadMeeting(tenant, viewer, id)]))[0]!;
  }

  async listMeetings(tenant: TenantContext, viewer: CrmViewer, q: MeetingsQuery): Promise<Paginated<MeetingDto>> {
    const filter: Record<string, unknown> = { organizationId: tenant.organizationId };
    if (q.from || q.to) filter.startAt = { ...(q.from && { $gte: new Date(q.from) }), ...(q.to && { $lte: new Date(q.to) }) };
    if (q.statuses?.length) filter.status = { $in: q.statuses };
    if (q.mine) filter.$or = [{ organizerId: viewer.oid }, { attendeeUserIds: viewer.oid }];
    if (q.recordType && q.recordId) {
      await assertVisible(tenant, viewer, q.recordType, q.recordId, 'query.recordId');
      filter[q.recordType === 'contact' ? 'contactIds' : `${q.recordType}Id`] = new Types.ObjectId(q.recordId);
    }
    const scoped = withAccess(filter, meetingAccess(viewer));
    const dir = q.order === 'asc' ? 1 : -1;
    const [rows, total] = await Promise.all([
      MeetingModel.find(scoped).sort({ startAt: dir, _id: dir }).skip((q.page - 1) * q.limit).limit(q.limit).lean<Meeting[]>(),
      MeetingModel.countDocuments(scoped),
    ]);
    return paginated(await this.meetingDtos(tenant, viewer, rows), q.page, q.limit, total);
  }

  async meetingDetail(tenant: TenantContext, viewer: CrmViewer, id: string) {
    return (await this.meetingDtos(tenant, viewer, [await this.loadMeeting(tenant, viewer, id)]))[0]!;
  }

  // ── Notes & timeline ──────────────────────────────────────────────────────

  async createNote(req: Request, tenant: TenantContext, viewer: CrmViewer, body: CreateNoteInput) {
    for (const link of body.links) await assertVisible(tenant, viewer, link.type, link.id, 'body.links');
    const [note] = await NoteModel.create([{ organizationId: tenant.organizationId, authorId: viewer.oid, content: body.content, visibility: body.visibility, links: body.links.map((l) => ({ type: l.type, id: new Types.ObjectId(l.id) })) }]);
    // Private notes leave no trace in the shared activity stream.
    if (body.visibility === 'RECORD') await this.activity.record(tenant, { type: 'NOTE_ADDED', actorId: viewer.oid, primary: body.links[0]!, links: body.links, data: { noteId: String(note!._id) } });
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.NOTE_CREATE, resourceType: 'Note', resourceId: note!._id, metadata: { visibility: body.visibility, linked: body.links.map((l) => l.type) } });
    return { id: String(note!._id) };
  }

  /** Only the author edits or deletes a note. */
  private async ownNote(tenant: TenantContext, viewer: CrmViewer, id: string) {
    const note = await NoteModel.findOne({ _id: new Types.ObjectId(id), organizationId: tenant.organizationId, $or: [{ visibility: 'RECORD' }, { authorId: viewer.oid }] }).lean<Note>();
    if (!note) throw Errors.notFound('Note');
    // The note must still be reachable through a record the member can see.
    await assertVisible(tenant, viewer, note.links[0]!.type, note.links[0]!.id);
    if (!note.authorId.equals(viewer.oid)) throw Errors.forbidden('Only the author can change this note');
    return note;
  }

  async updateNote(req: Request, tenant: TenantContext, viewer: CrmViewer, id: string, body: { content: string; version: number }) {
    const note = await this.ownNote(tenant, viewer, id);
    const result = await NoteModel.updateOne({ _id: note._id, organizationId: tenant.organizationId, version: body.version }, { $set: { content: body.content, editedAt: new Date() }, $inc: { version: 1 } });
    if (result.matchedCount !== 1) throw conflict();
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.NOTE_UPDATE, resourceType: 'Note', resourceId: id, metadata: {} });
    return { id };
  }

  async deleteNote(req: Request, tenant: TenantContext, viewer: CrmViewer, id: string) {
    const note = await this.ownNote(tenant, viewer, id);
    await NoteModel.deleteOne({ _id: note._id, organizationId: tenant.organizationId });
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.NOTE_DELETE, resourceType: 'Note', resourceId: id, metadata: { visibility: note.visibility } });
  }

  async timeline(tenant: TenantContext, viewer: CrmViewer, q: { recordType: CrmRecordType; recordId: string; before?: string | undefined; limit: number }): Promise<TimelineItemDto[]> {
    const id = await assertVisible(tenant, viewer, q.recordType, q.recordId, 'query.recordId');
    return this.activity.timeline(tenant, viewer, q.recordType, id, { ...(q.before && { before: new Date(q.before) }), limit: q.limit });
  }

  // ── Reminders & notifications ─────────────────────────────────────────────

  /**
   * Delivers due task reminders across organizations (worker job, every minute). Each task is
   * claimed atomically (`reminderSentAt` set only if still null) and the notification has a
   * unique dedupe key, so overlapping runs or retries never produce duplicates.
   */
  static async deliverDueReminders(now = new Date(), batch = 500, logger?: Logger): Promise<{ delivered: number }> {
    const due = await TaskModel.find({ reminderSentAt: null, reminderAt: { $ne: null, $lte: now }, status: { $in: ['OPEN', 'IN_PROGRESS'] } }, { _id: 1, organizationId: 1, assignedTo: 1, title: 1, dueAt: 1, reminderAt: 1 })
      .setOptions({ skipTenantGuard: true })
      .sort({ reminderAt: 1 })
      .limit(batch)
      .lean<Task[]>();
    let delivered = 0;
    for (const task of due) {
      const claimed = await TaskModel.updateOne({ _id: task._id, organizationId: task.organizationId, reminderSentAt: null, reminderAt: task.reminderAt }, { $set: { reminderSentAt: now } });
      if (claimed.modifiedCount !== 1) continue;
      const dedupeKey = `task:${String(task._id)}:${task.reminderAt!.getTime()}`;
      try {
        const res = await CrmNotificationModel.updateOne(
          { organizationId: task.organizationId, dedupeKey },
          { $setOnInsert: { organizationId: task.organizationId, userId: task.assignedTo, type: 'TASK_REMINDER', title: task.title, taskId: task._id, dueAt: task.dueAt, readAt: null, dedupeKey } },
          { upsert: true },
        );
        if (res.upsertedCount) delivered += 1;
      } catch (error) {
        if ((error as { code?: number }).code !== 11000) {
          logger?.error({ err: error, taskId: String(task._id) }, 'Task reminder delivery failed');
          await TaskModel.updateOne({ _id: task._id, organizationId: task.organizationId, reminderSentAt: now }, { $set: { reminderSentAt: null } });
        }
      }
    }
    return { delivered };
  }

  async notifications(tenant: TenantContext, viewer: CrmViewer, q: { unread?: boolean | undefined; limit: number }): Promise<{ items: CrmNotificationDto[]; unread: number }> {
    // Deliver this member's due reminders on read, so reminders appear even without a worker.
    if (!this.ctx.queues) await WorkService.deliverDueReminders(new Date(), 500, this.ctx.logger);
    const base = { organizationId: tenant.organizationId, userId: viewer.oid };
    const [rows, unread] = await Promise.all([
      CrmNotificationModel.find({ ...base, ...(q.unread && { readAt: null }) }).sort({ createdAt: -1 }).limit(q.limit).lean<CrmNotification[]>(),
      CrmNotificationModel.countDocuments({ ...base, readAt: null }),
    ]);
    return { items: rows.map((n) => ({ id: String(n._id), type: n.type, title: n.title, taskId: String(n.taskId), dueAt: iso(n.dueAt), readAt: iso(n.readAt), createdAt: n.createdAt.toISOString() })), unread };
  }

  async markRead(tenant: TenantContext, viewer: CrmViewer, ids: string[] | 'all') {
    const filter = { organizationId: tenant.organizationId, userId: viewer.oid, readAt: null, ...(ids !== 'all' && { _id: { $in: ids.map((i) => new Types.ObjectId(i)) } }) };
    const result = await CrmNotificationModel.updateMany(filter, { $set: { readAt: new Date() } });
    return { updated: result.modifiedCount };
  }
}
