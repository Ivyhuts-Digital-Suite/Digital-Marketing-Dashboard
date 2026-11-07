import { randomUUID } from 'node:crypto';
import type { Request } from 'express';
import { Types } from 'mongoose';
import {
  AUDIT_ACTIONS,
  CRM_REPORT_SECTIONS,
  MAX_REPORT_RUN_ATTEMPTS,
  nextReportRun,
  PERMISSIONS,
  REPORT_ARTIFACT_RETENTION_DAYS,
  REPORT_SECTION_PERMISSIONS,
  resolvePermissions,
  type ReportDeliveryStatus,
  type ReportFormat,
} from '@mp/shared';
import type { ReportDefinitionDto, ReportDocumentDto, ReportRunDto, ReportScheduleDto } from '@mp/types';
import type { ReportConfigInput, ReportScheduleInput } from '@mp/validators';
import type { AppContext } from '../../app-context';
import { AppError, Errors } from '../../lib/errors';
import { actorForUser, has, type AiActor } from '../ai/runtime/tenant';
import { OrganizationMemberModel } from '../members/member.model';
import { toCsv } from '../performance/analytics/export.service';
import { UserModel } from '../users/user.model';
import { ReportBuilder, reportRange } from './builder';
import { ReportDefinitionModel, ReportRunModel, ReportScheduleModel, type ReportDefinition, type ReportRun, type ReportSchedule } from './models';
import { renderReportCsv, renderReportPdf } from './pdf';

const LEASE_MS = 10 * 60_000;
const P = PERMISSIONS;
const fileSlug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'report';
const crmIn = (sections: readonly string[]) => sections.some((s) => (CRM_REPORT_SECTIONS as readonly string[]).includes(s));

export interface Rendered {
  filename: string;
  contentType: string;
  body: Buffer | string;
}

/**
 * Automated reporting (M9). Reports are built with the existing services within a member's
 * permissions and record access; scheduled reports are generated with the schedule owner's
 * CURRENT permissions and delivered only to members who may see every included section.
 */
export class ReportsService {
  readonly builder: ReportBuilder;
  private readonly workerId = `rep-${process.pid}-${randomUUID().slice(0, 8)}`;

  constructor(private readonly ctx: AppContext) {
    this.builder = new ReportBuilder(ctx);
  }

  // ── Preview & export ───────────────────────────────────────────────────

  preview(actor: AiActor, config: ReportConfigInput, generatedFor: string): Promise<ReportDocumentDto> {
    return this.builder.build(actor, config, { generatedFor });
  }

  render(doc: ReportDocumentDto, format: 'pdf' | 'csv'): Rendered {
    const base = `${fileSlug(doc.title)}-${doc.range.from}-${doc.range.to}`;
    return format === 'pdf'
      ? { filename: `${base}.pdf`, contentType: 'application/pdf', body: renderReportPdf(doc) }
      : { filename: `${base}.csv`, contentType: 'text/csv; charset=utf-8', body: renderReportCsv(doc, toCsv) };
  }

  async export(req: Request, actor: AiActor, config: ReportConfigInput, format: 'pdf' | 'csv', generatedFor: string): Promise<Rendered> {
    const doc = await this.preview(actor, config, generatedFor);
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.REPORT_EXPORT, resourceType: 'ReportDefinition', metadata: { format, sections: config.sections, range: doc.range, included: doc.sections.filter((s) => s.included).map((s) => s.key) } });
    return this.render(doc, format);
  }

  // ── Authorization of readers ───────────────────────────────────────────

  /**
   * Whether a member may receive / download a report with these sections. Recipients must be
   * active members with reports:read and every section permission; reports with CRM sections
   * built from organization-wide data need org-wide CRM access (the owner always qualifies for
   * their own scope).
   */
  async readerAuthorization(organizationId: Types.ObjectId, userId: Types.ObjectId, sections: readonly string[], crmScope: 'ORG' | 'OWN' | 'NONE', ownerId: Types.ObjectId | null): Promise<{ ok: boolean; reason: string | null; email: string | null; name: string }> {
    const [member, user] = await Promise.all([
      OrganizationMemberModel.findOne({ organizationId, userId, status: 'ACTIVE' }, { role: 1 }).lean(),
      UserModel.findById(userId, { email: 1, name: 1, status: 1 }).lean(),
    ]);
    const name = user?.name ?? 'Former member';
    if (!member || !user || user.status !== 'ACTIVE') return { ok: false, reason: 'Not an active member of this organization.', email: null, name };
    const perms = resolvePermissions(member.role);
    if (!perms.includes(P.REPORTS_READ)) return { ok: false, reason: 'Role cannot read reports.', email: user.email, name };
    for (const s of sections) {
      const missing = (REPORT_SECTION_PERMISSIONS[s as keyof typeof REPORT_SECTION_PERMISSIONS] ?? []).filter((p) => !perms.includes(p));
      if (missing.length) return { ok: false, reason: `Role cannot see the ${s.replace(/_/g, ' ')} section.`, email: user.email, name };
    }
    const isOwner = Boolean(ownerId && ownerId.equals(userId));
    if (crmIn(sections) && crmScope !== 'NONE' && !isOwner) {
      if (crmScope === 'OWN') return { ok: false, reason: 'The report contains the owner’s own CRM records only; it can be sent to the owner only.', email: user.email, name };
      if (!perms.includes(P.CRM_ACCESS_ALL)) return { ok: false, reason: 'Needs organization-wide CRM access for the CRM sections.', email: user.email, name };
    }
    return { ok: true, reason: null, email: user.email, name };
  }

  // ── Definitions ────────────────────────────────────────────────────────

  private async definitionDto(d: ReportDefinition): Promise<ReportDefinitionDto> {
    const u = d.createdBy ? await UserModel.findById(d.createdBy, { name: 1 }).lean() : null;
    return { id: String(d._id), description: d.description, config: d.config as ReportDefinitionDto['config'], createdBy: d.createdBy ? { id: String(d.createdBy), name: u?.name ?? 'Former member' } : null, updatedAt: d.updatedAt.toISOString(), version: d.version };
  }

  async listDefinitions(actor: AiActor) {
    const rows = await ReportDefinitionModel.find({ organizationId: actor.tenant.organizationId, archivedAt: null }).sort({ updatedAt: -1 }).limit(100).lean<ReportDefinition[]>();
    return Promise.all(rows.map((d) => this.definitionDto(d)));
  }

  async createDefinition(req: Request, actor: AiActor, input: { config: ReportConfigInput; description?: string | undefined }) {
    const [d] = await ReportDefinitionModel.create([{ organizationId: actor.tenant.organizationId, config: input.config, description: input.description ?? null, createdBy: actor.userId }]);
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.REPORT_DEFINITION_CREATE, resourceType: 'ReportDefinition', resourceId: d!._id, metadata: { sections: input.config.sections } });
    return this.definitionDto(d!.toObject());
  }

  async updateDefinition(req: Request, actor: AiActor, id: string, input: { config?: ReportConfigInput | undefined; description?: string | null | undefined; version: number }) {
    const { version, ...fields } = input;
    const d = await ReportDefinitionModel.findOneAndUpdate({ _id: new Types.ObjectId(id), organizationId: actor.tenant.organizationId, archivedAt: null, version }, { $set: fields, $inc: { version: 1 } }, { returnDocument: 'after' }).lean<ReportDefinition>();
    if (!d) {
      if (await ReportDefinitionModel.exists({ _id: new Types.ObjectId(id), organizationId: actor.tenant.organizationId, archivedAt: null })) throw Errors.conflict('The report was changed by someone else. Reload and try again.');
      throw Errors.notFound('Report');
    }
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.REPORT_DEFINITION_UPDATE, resourceType: 'ReportDefinition', resourceId: d._id, metadata: { changed: Object.keys(fields) } });
    return this.definitionDto(d);
  }

  async deleteDefinition(req: Request, actor: AiActor, id: string) {
    const r = await ReportDefinitionModel.updateOne({ _id: new Types.ObjectId(id), organizationId: actor.tenant.organizationId, archivedAt: null }, { $set: { archivedAt: new Date() } });
    if (!r.matchedCount) throw Errors.notFound('Report');
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.REPORT_DEFINITION_DELETE, resourceType: 'ReportDefinition', resourceId: id });
  }

  // ── Schedules ──────────────────────────────────────────────────────────

  private async scheduleDto(s: ReportSchedule): Promise<ReportScheduleDto> {
    const crmScope = crmIn(s.config.sections) ? 'ORG' : 'NONE';
    const owner = await UserModel.findById(s.ownerId, { name: 1 }).lean();
    const recipients = await Promise.all(
      s.recipientIds.map(async (id) => {
        const a = await this.readerAuthorization(s.organizationId, id, s.config.sections, crmScope, s.ownerId);
        return { id: String(id), name: a.name, email: a.email ?? '', authorized: a.ok, reason: a.reason };
      }),
    );
    return {
      id: String(s._id),
      name: s.name,
      config: s.config as ReportScheduleDto['config'],
      frequency: s.frequency,
      hour: s.hour,
      dayOfWeek: s.dayOfWeek,
      dayOfMonth: s.dayOfMonth,
      timezone: s.timezone,
      recipients,
      formats: s.formats,
      enabled: s.enabled,
      nextRunAt: s.nextRunAt ? s.nextRunAt.toISOString() : null,
      lastRunAt: s.lastRunAt ? s.lastRunAt.toISOString() : null,
      owner: { id: String(s.ownerId), name: owner?.name ?? 'Former member' },
      version: s.version,
    };
  }

  private async assertRecipients(actor: AiActor, ids: string[]) {
    const unique = [...new Set(ids)];
    const members = await OrganizationMemberModel.countDocuments({ organizationId: actor.tenant.organizationId, userId: { $in: unique.map((i) => new Types.ObjectId(i)) }, status: 'ACTIVE' });
    // Only members of this organization can receive its reports (no external addresses).
    if (members !== unique.length) throw new AppError(422, 'VALIDATION_ERROR', 'Every recipient must be an active member of this organization.');
    return unique.map((i) => new Types.ObjectId(i));
  }

  async listSchedules(actor: AiActor) {
    const rows = await ReportScheduleModel.find({ organizationId: actor.tenant.organizationId, archivedAt: null }).sort({ createdAt: -1 }).limit(100).lean<ReportSchedule[]>();
    return Promise.all(rows.map((s) => this.scheduleDto(s)));
  }

  async getSchedule(actor: AiActor, id: string) {
    const s = await ReportScheduleModel.findOne({ _id: new Types.ObjectId(id), organizationId: actor.tenant.organizationId, archivedAt: null }).lean<ReportSchedule>();
    if (!s) throw Errors.notFound('Schedule');
    return s;
  }

  async createSchedule(req: Request, actor: AiActor, input: ReportScheduleInput) {
    const recipientIds = await this.assertRecipients(actor, input.recipientIds);
    const { recipientIds: _r, ...fields } = input;
    const [s] = await ReportScheduleModel.create([{ ...fields, organizationId: actor.tenant.organizationId, recipientIds, ownerId: actor.userId!, nextRunAt: input.enabled ? nextReportRun(input, new Date()) : null }]);
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.REPORT_SCHEDULE_CREATE, resourceType: 'ReportSchedule', resourceId: s!._id, metadata: { frequency: input.frequency, sections: input.config.sections, recipients: recipientIds.length, formats: input.formats } });
    return this.scheduleDto(s!.toObject());
  }

  async updateSchedule(req: Request, actor: AiActor, id: string, input: ReportScheduleInput & { version: number }) {
    await this.getSchedule(actor, id);
    const recipientIds = await this.assertRecipients(actor, input.recipientIds);
    const { recipientIds: _r, version, ...fields } = input;
    const s = await ReportScheduleModel.findOneAndUpdate(
      { _id: new Types.ObjectId(id), organizationId: actor.tenant.organizationId, archivedAt: null, version },
      // Editing transfers ownership: the editor's permissions now generate the report.
      { $set: { ...fields, recipientIds, ownerId: actor.userId, nextRunAt: input.enabled ? nextReportRun(input, new Date()) : null }, $inc: { version: 1 } },
      { returnDocument: 'after' },
    ).lean<ReportSchedule>();
    if (!s) throw Errors.conflict('The schedule was changed by someone else. Reload and try again.');
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.REPORT_SCHEDULE_UPDATE, resourceType: 'ReportSchedule', resourceId: s._id, metadata: { enabled: input.enabled, frequency: input.frequency, recipients: recipientIds.length } });
    return this.scheduleDto(s);
  }

  async deleteSchedule(req: Request, actor: AiActor, id: string) {
    const r = await ReportScheduleModel.updateOne({ _id: new Types.ObjectId(id), organizationId: actor.tenant.organizationId, archivedAt: null }, { $set: { archivedAt: new Date(), enabled: false, nextRunAt: null } });
    if (!r.matchedCount) throw Errors.notFound('Schedule');
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.REPORT_SCHEDULE_DELETE, resourceType: 'ReportSchedule', resourceId: id });
  }

  scheduleView(s: ReportSchedule) {
    return this.scheduleDto(s);
  }

  // ── Runs ───────────────────────────────────────────────────────────────

  private dispatch(run: Pick<ReportRun, '_id' | 'organizationId' | 'attempts'>, delayMs = 0) {
    if (this.ctx.queues) return this.ctx.queues.integrations.enqueueReportRun({ organizationId: String(run.organizationId), runId: String(run._id), dispatch: run.attempts }, delayMs);
    setTimeout(() => {
      this.process(String(run.organizationId), String(run._id)).catch((error) => this.ctx.logger.error({ err: { message: (error as Error).message }, runId: String(run._id) }, 'Report run failed unexpectedly'));
    }, delayMs);
    return Promise.resolve();
  }

  /** Creates (once) the run for a schedule occurrence and queues it. */
  private async createRun(schedule: ReportSchedule, idempotencyKey: string, scheduledFor: Date | null, requestedBy: Types.ObjectId | null) {
    try {
      const [run] = await ReportRunModel.create([{ organizationId: schedule.organizationId, scheduleId: schedule._id, idempotencyKey, title: schedule.config.title, scheduledFor, requestedBy, formats: schedule.formats, sections: schedule.config.sections }]);
      await this.dispatch(run!.toObject());
      return run!.toObject();
    } catch (error) {
      if ((error as { code?: number }).code === 11000) return (await ReportRunModel.findOne({ organizationId: schedule.organizationId, idempotencyKey }).lean<ReportRun>())!;
      throw error;
    }
  }

  async runNow(req: Request, actor: AiActor, id: string) {
    const s = await this.getSchedule(actor, id);
    const minute = Math.floor(Date.now() / 60_000);
    const run = await this.createRun(s, `manual:${String(s._id)}:${minute}`, null, actor.userId);
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.REPORT_RUN, resourceType: 'ReportRun', resourceId: run._id, metadata: { scheduleId: String(s._id), manual: true } });
    return run;
  }

  /**
   * Scheduler tick: claims every due schedule with a compare-and-set on `nextRunAt` (so two
   * schedulers never both claim an occurrence) and creates one run per occurrence.
   */
  async tick(now = new Date()) {
    const due = await ReportScheduleModel.find({ enabled: true, archivedAt: null, nextRunAt: { $lte: now } }).setOptions({ skipTenantGuard: true }).limit(200).lean<ReportSchedule[]>();
    let queued = 0;
    for (const s of due) {
      const next = nextReportRun(s, now);
      const claimed = await ReportScheduleModel.updateOne({ _id: s._id, organizationId: s.organizationId, nextRunAt: s.nextRunAt }, { $set: { nextRunAt: next, lastRunAt: now } });
      if (!claimed.modifiedCount) continue;
      await this.createRun(s, `${String(s._id)}:${s.nextRunAt!.toISOString()}`, s.nextRunAt, null);
      queued += 1;
    }
    return { queued, ...(await this.recover(now)) };
  }

  /** Generates and delivers one run. Safe to call repeatedly: claimed with a lease; deliveries already sent are skipped. */
  async process(organizationId: string, runId: string) {
    const orgId = new Types.ObjectId(organizationId);
    const now = new Date();
    const run = await ReportRunModel.findOneAndUpdate(
      { _id: new Types.ObjectId(runId), organizationId: orgId, attempts: { $lt: MAX_REPORT_RUN_ATTEMPTS }, $or: [{ status: 'QUEUED' }, { status: 'RUNNING', 'lease.expiresAt': { $lt: now } }] },
      { $set: { status: 'RUNNING', lease: { owner: this.workerId, expiresAt: new Date(now.getTime() + LEASE_MS) }, startedAt: now, error: null }, $inc: { attempts: 1 } },
      { returnDocument: 'after' },
    ).lean<ReportRun>();
    if (!run) return null;
    const fail = async (message: string) => {
      await ReportRunModel.updateOne({ _id: run._id, organizationId: orgId }, { $set: { status: 'FAILED', error: message, finishedAt: new Date(), 'lease.owner': null } });
      await this.ctx.audit.record({ organizationId: orgId, actorType: 'system', action: AUDIT_ACTIONS.REPORT_RUN, resourceType: 'ReportRun', resourceId: run._id, metadata: { status: 'FAILED', reason: message } });
      return { status: 'FAILED' as const };
    };
    const schedule = run.scheduleId ? await ReportScheduleModel.findOne({ _id: run.scheduleId, organizationId: orgId }).lean<ReportSchedule>() : null;
    if (!schedule || schedule.archivedAt) return fail('The schedule was deleted.');
    // Generated with the owner's CURRENT membership and permissions.
    let owner: AiActor;
    try {
      owner = await actorForUser(orgId, schedule.ownerId);
    } catch {
      return fail('The schedule owner is no longer a member of this organization. Edit the schedule to take it over.');
    }
    if (!has(owner.tenant, P.REPORTS_READ)) return fail('The schedule owner can no longer read reports.');
    const ownerUser = await UserModel.findById(schedule.ownerId, { name: 1 }).lean();
    let doc: ReportDocumentDto;
    try {
      doc = await this.builder.build(owner, schedule.config, { timezone: schedule.timezone, at: run.scheduledFor ?? now, generatedFor: `${ownerUser?.name ?? 'schedule owner'} (scheduled)` });
    } catch {
      await ReportRunModel.updateOne({ _id: run._id, organizationId: orgId }, { $set: { status: 'QUEUED', 'lease.owner': null, 'lease.expiresAt': null, error: 'Generation failed; will retry.' } });
      if (run.attempts < MAX_REPORT_RUN_ATTEMPTS) await this.dispatch(run, 60_000 * run.attempts);
      else return fail('The report could not be generated.');
      return { status: 'QUEUED' as const };
    }
    const pdf = schedule.formats.includes('PDF') ? renderReportPdf(doc) : null;
    const csv = schedule.formats.includes('CSV') ? renderReportCsv(doc, toCsv) : null;
    await ReportRunModel.updateOne(
      { _id: run._id, organizationId: orgId },
      { $set: { range: doc.range, crmScope: doc.crmScope, files: { pdf, csv }, filesExpireAt: new Date(Date.now() + REPORT_ARTIFACT_RETENTION_DAYS * 86_400_000), title: doc.title } },
    );

    const deliveries = [...run.deliveries];
    const already = new Set(deliveries.filter((d) => d.status === 'SENT' || d.status === 'SKIPPED_UNAUTHORIZED').map((d) => String(d.userId)));
    const slug = `${fileSlug(doc.title)}-${doc.range.from}-${doc.range.to}`;
    for (const userId of schedule.recipientIds) {
      if (already.has(String(userId))) continue;
      const auth = await this.readerAuthorization(orgId, userId, schedule.config.sections, doc.crmScope, schedule.ownerId);
      let status: ReportDeliveryStatus;
      let reason: string | null = null;
      if (!auth.ok) {
        status = 'SKIPPED_UNAUTHORIZED';
        reason = auth.reason;
      } else if (!this.ctx.mailer.configured || !auth.email) {
        status = 'SKIPPED_NO_EMAIL';
        reason = 'Email delivery is not configured; the report is available in the run history.';
      } else {
        try {
          await this.ctx.mailer.deliver({
            to: auth.email,
            subject: `${doc.title} — ${doc.range.from} to ${doc.range.to}`,
            text: [`${doc.title} for ${doc.organizationName}`, `Period: ${doc.range.from} to ${doc.range.to}`, '', 'The report is attached. It contains confidential business data of your organization; do not forward it outside the organization.', 'You receive it because you are a recipient of a scheduled report. A report manager can remove you from the schedule.'].join('\n'),
            attachments: [...(pdf ? [{ filename: `${slug}.pdf`, content: pdf, contentType: 'application/pdf' }] : []), ...(csv ? [{ filename: `${slug}.csv`, content: csv, contentType: 'text/csv' }] : [])],
          });
          status = 'SENT';
        } catch {
          status = 'FAILED';
          reason = 'The email could not be delivered.';
        }
      }
      const idx = deliveries.findIndex((d) => d.userId.equals(userId));
      const entry = { userId, status, at: new Date(), reason };
      if (idx >= 0) deliveries[idx] = entry;
      else deliveries.push(entry);
      await this.ctx.audit.record({ organizationId: orgId, actorType: 'system', action: AUDIT_ACTIONS.REPORT_DELIVERY, resourceType: 'ReportRun', resourceId: run._id, metadata: { recipient: String(userId), status } });
    }
    const failed = deliveries.filter((d) => d.status === 'FAILED').length;
    const sent = deliveries.filter((d) => d.status === 'SENT').length;
    const retry = failed > 0 && run.attempts < MAX_REPORT_RUN_ATTEMPTS;
    const status = retry ? 'QUEUED' : failed === 0 ? 'SUCCEEDED' : sent > 0 ? 'PARTIAL' : 'FAILED';
    await ReportRunModel.updateOne({ _id: run._id, organizationId: orgId }, { $set: { deliveries, status, finishedAt: retry ? null : new Date(), 'lease.owner': null, 'lease.expiresAt': null, error: failed ? `${failed} delivery(ies) failed${retry ? '; retrying' : ''}.` : null } });
    if (retry) await this.dispatch({ ...run, attempts: run.attempts }, 60_000 * run.attempts);
    await ReportScheduleModel.updateOne({ _id: schedule._id, organizationId: orgId }, { $set: { lastRunAt: new Date() } });
    if (!retry) await this.ctx.audit.record({ organizationId: orgId, actorType: 'system', action: AUDIT_ACTIONS.REPORT_RUN, resourceType: 'ReportRun', resourceId: run._id, metadata: { status, sent, failed, skipped: deliveries.length - sent - failed } });
    return { status };
  }

  /** Crashed runs are re-queued; lost jobs re-dispatched; expired files purged. */
  async recover(now = new Date()) {
    const stuck = await ReportRunModel.find({ $or: [{ status: 'RUNNING', 'lease.expiresAt': { $lt: now } }, { status: 'QUEUED', updatedAt: { $lt: new Date(now.getTime() - 10 * 60_000) } }] }).setOptions({ skipTenantGuard: true }).limit(200).lean<ReportRun[]>();
    let redispatched = 0;
    for (const r of stuck) {
      if (r.attempts >= MAX_REPORT_RUN_ATTEMPTS) {
        await ReportRunModel.updateOne({ _id: r._id, organizationId: r.organizationId, status: r.status }, { $set: { status: 'FAILED', error: 'The report did not complete after several attempts.', finishedAt: now } });
        continue;
      }
      await ReportRunModel.updateOne({ _id: r._id, organizationId: r.organizationId }, { $set: { status: 'QUEUED', 'lease.owner': null, 'lease.expiresAt': null, updatedAt: now } });
      await this.dispatch(r);
      redispatched += 1;
    }
    const purged = await ReportRunModel.updateMany({ filesExpireAt: { $lt: now } }, { $set: { files: { pdf: null, csv: null }, filesExpireAt: null } }).setOptions({ skipTenantGuard: true });
    return { redispatched, purgedFiles: purged.modifiedCount };
  }

  async listRuns(actor: AiActor, q: { page: number; limit: number; scheduleId?: string | undefined }) {
    const filter: Record<string, unknown> = { organizationId: actor.tenant.organizationId, ...(q.scheduleId && { scheduleId: new Types.ObjectId(q.scheduleId) }) };
    const [rows, total] = await Promise.all([ReportRunModel.find(filter).sort({ createdAt: -1 }).skip((q.page - 1) * q.limit).limit(q.limit).lean<ReportRun[]>(), ReportRunModel.countDocuments(filter)]);
    const schedules = await ReportScheduleModel.find({ organizationId: actor.tenant.organizationId, _id: { $in: rows.map((r) => r.scheduleId).filter(Boolean) } }, { name: 1 }).lean();
    const users = await UserModel.find({ _id: { $in: rows.flatMap((r) => r.deliveries.map((d) => d.userId)) } }, { name: 1 }).lean();
    const items: ReportRunDto[] = rows.map((r) => ({
      id: String(r._id),
      scheduleId: r.scheduleId ? String(r.scheduleId) : null,
      scheduleName: schedules.find((s) => r.scheduleId && s._id.equals(r.scheduleId))?.name ?? null,
      title: r.title,
      status: r.status,
      scheduledFor: r.scheduledFor ? r.scheduledFor.toISOString() : null,
      startedAt: r.startedAt ? r.startedAt.toISOString() : null,
      finishedAt: r.finishedAt ? r.finishedAt.toISOString() : null,
      attempts: r.attempts,
      range: r.range,
      formats: r.formats,
      available: Boolean(r.filesExpireAt && r.filesExpireAt > new Date()),
      deliveries: r.deliveries.map((d) => ({ recipient: { id: String(d.userId), name: users.find((u) => u._id.equals(d.userId))?.name ?? 'Former member' }, status: d.status, at: d.at.toISOString(), reason: d.reason })),
      error: r.error,
    }));
    return { items, total, page: q.page, limit: q.limit };
  }

  /** Download of a generated run: the reader must be authorized for it exactly like a recipient. */
  async download(req: Request, actor: AiActor, runId: string, format: 'pdf' | 'csv'): Promise<Rendered> {
    const run = await ReportRunModel.findOne({ _id: new Types.ObjectId(runId), organizationId: actor.tenant.organizationId }).select('+files').lean<ReportRun>();
    if (!run) throw Errors.notFound('Report run');
    const schedule = run.scheduleId ? await ReportScheduleModel.findOne({ _id: run.scheduleId, organizationId: actor.tenant.organizationId }, { ownerId: 1 }).lean() : null;
    const auth = await this.readerAuthorization(actor.tenant.organizationId, actor.userId!, run.sections, run.crmScope, schedule?.ownerId ?? run.requestedBy);
    if (!auth.ok) throw Errors.forbidden(auth.reason ?? 'You cannot read this report');
    const body = format === 'pdf' ? run.files?.pdf : run.files?.csv;
    if (!body || !run.filesExpireAt || run.filesExpireAt < new Date()) throw Errors.notFound('Report file (it may have expired)');
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.REPORT_DOWNLOAD, resourceType: 'ReportRun', resourceId: run._id, metadata: { format } });
    const slug = `${fileSlug(run.title)}-${run.range?.from ?? ''}-${run.range?.to ?? ''}`;
    return format === 'pdf' ? { filename: `${slug}.pdf`, contentType: 'application/pdf', body: Buffer.from(body as Buffer) } : { filename: `${slug}.csv`, contentType: 'text/csv; charset=utf-8', body: body as string };
  }
}

export { reportRange };
export type { ReportFormat };
