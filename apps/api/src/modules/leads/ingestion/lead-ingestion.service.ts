import { Types, type ClientSession } from 'mongoose';
import { AUDIT_ACTIONS, type ConsentState } from '@mp/shared';
import { withTransaction } from '../../../lib/database';
import type { Logger } from '../../../lib/logger';
import type { TenantScope } from '../../../lib/mongoose/tenant-repository';
import type { AuditService } from '../../audit/audit.service';
import { LeadAttributionService, loadAttributionSettings, type LeadAttributionSettings } from '../attribution/attribution.service';
import { LeadIdentityModel, identityHash, type LeadIdentity } from '../models/lead-identity.model';
import { LeadModel, type Lead, type LeadSubmission } from '../models/lead.model';
import { normalizeLeadInput, type NormalizedLead } from './normalization';
import type { IngestionContext, IngestionResult, LeadInput } from './types';

const MAX_ATTEMPTS = 4;

const isDuplicateKeyError = (error: unknown) => (error as { code?: number })?.code === 11000;

export class LeadInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LeadInputError';
  }
}

/**
 * The single pipeline every lead goes through, whatever its source:
 *
 *   normalize → idempotency check → deterministic match → create | merge | flag → attribute → persist → audit
 *
 * Matching rules (never across organizations, never on names):
 *   1. same provider lead ID          → the same delivery again: no-op (`duplicate_delivery`)
 *   2. same normalized email          → same person: the submission joins that lead (`merged`)
 *   3. same normalized phone, and no conflicting email → same person (`merged`)
 *   4. same phone but a different email → uncertain: a new lead marked POSSIBLE duplicate
 * Manual entries use the `flag` policy: they are never merged automatically.
 *
 * Concurrency: identity keys (hashed email / phone) have a unique index. Two concurrent
 * submissions for the same person collide on it; the loser retries and then merges.
 */
export class LeadIngestionService {
  private readonly attribution = new LeadAttributionService();

  constructor(
    private readonly audit: AuditService,
    private readonly logger: Logger,
  ) {}

  async ingest(scope: TenantScope, input: LeadInput, context: IngestionContext): Promise<IngestionResult> {
    const normalized = normalizeLeadInput(input);
    const c = normalized.contact;
    if (!c.emailNormalized && !c.phoneKey && !c.fullName && !c.company) {
      throw new LeadInputError('The submission contains no usable name, email, phone or company');
    }
    const settings = await loadAttributionSettings(scope);

    for (let attempt = 1; ; attempt += 1) {
      try {
        const result = await withTransaction((session) => this.ingestOnce(scope, input, normalized, context, settings, session));
        await this.recordAudit(scope, input, context, result);
        return result;
      } catch (error) {
        if (isDuplicateKeyError(error) && attempt < MAX_ATTEMPTS) {
          // A concurrent submission claimed the same identity or provider lead ID: re-run and match it.
          this.logger.debug({ organizationId: String(scope.organizationId), attempt }, 'Lead identity race; retrying');
          continue;
        }
        throw error;
      }
    }
  }

  private async ingestOnce(scope: TenantScope, input: LeadInput, n: NormalizedLead, context: IngestionContext, settings: LeadAttributionSettings, session: ClientSession): Promise<IngestionResult> {
    const org = scope.organizationId;
    if (n.providerLeadKey) {
      const existing = await LeadModel.findOne({ organizationId: org, providerLeadKeys: n.providerLeadKey }, { _id: 1 }).session(session).lean();
      if (existing) return { outcome: 'duplicate_delivery', leadId: existing._id };
    }

    const emailHash = n.contact.emailNormalized ? identityHash('email', n.contact.emailNormalized) : null;
    const phoneHash = n.contact.phoneKey ? identityHash('phone', n.contact.phoneKey) : null;
    const identities = await LeadIdentityModel.find({
      organizationId: org,
      $or: [...(emailHash ? [{ kind: 'email' as const, valueHash: emailHash }] : []), ...(phoneHash ? [{ kind: 'phone' as const, valueHash: phoneHash }] : [])],
    })
      .session(session)
      .lean<LeadIdentity[]>();
    const byEmail = emailHash ? identities.find((i) => i.kind === 'email')?.leadId : undefined;
    const byPhone = phoneHash ? identities.find((i) => i.kind === 'phone')?.leadId : undefined;

    let target: { leadId: Types.ObjectId; joinedBy: LeadSubmission['joinedBy'] } | null = null;
    const candidates: Array<{ leadId: Types.ObjectId; reasons: string[] }> = [];
    if (byEmail) {
      target = { leadId: byEmail, joinedBy: 'email_match' };
      if (byPhone && !byPhone.equals(byEmail)) candidates.push({ leadId: byPhone, reasons: ['Same phone number, different email'] });
    } else if (byPhone) {
      const phoneLead = await LeadModel.findOne({ _id: byPhone, organizationId: org }, { 'contact.emailNormalized': 1 }).session(session).lean<Pick<Lead, 'contact'>>();
      const conflictingEmail = Boolean(phoneLead?.contact.emailNormalized && n.contact.emailNormalized && phoneLead.contact.emailNormalized !== n.contact.emailNormalized);
      if (conflictingEmail) candidates.push({ leadId: byPhone, reasons: ['Same phone number, different email'] });
      else target = { leadId: byPhone, joinedBy: 'phone_match' };
    }

    if (context.policy === 'flag' && target) {
      candidates.unshift({ leadId: target.leadId, reasons: [target.joinedBy === 'email_match' ? 'Same email address' : 'Same phone number'] });
      target = null;
    }

    const now = new Date();
    const submission: LeadSubmission = {
      sourceType: input.sourceType,
      sourceId: input.sourceId,
      provider: input.provider,
      providerLeadId: input.providerLeadId,
      eventId: context.eventId,
      message: n.message,
      submittedAt: input.submittedAt,
      receivedAt: context.receivedAt ?? now,
      joinedBy: target?.joinedBy ?? 'created',
    };

    if (target) {
      const lead = await LeadModel.findOne({ _id: target.leadId, organizationId: org }).session(session);
      if (lead && lead.duplicate.status !== 'MERGED' && !lead.erasedAt) {
        this.mergeInto(lead, input, n, submission);
        lead.attribution = await this.attribution.compute(scope, lead, settings, now);
        await lead.save({ session });
        // Claim identifiers the existing lead did not have yet (fails → retry → consistent).
        await this.claimIdentities(scope, lead._id, [emailHash && !byEmail ? ['email', emailHash] : null, phoneHash && !byPhone ? ['phone', phoneHash] : null], session);
        return { outcome: 'merged', leadId: lead._id };
      }
    }

    const leadId = new Types.ObjectId();
    const draft: Partial<Lead> & Pick<Lead, 'touchpoints' | 'submittedAt' | 'manualAttribution'> = {
      _id: leadId,
      organizationId: org,
      status: context.status ?? 'NEW',
      contact: n.contact,
      message: n.message,
      notes: context.notes ?? null,
      source: {
        type: input.sourceType,
        provider: input.provider,
        sourceId: input.sourceId,
        providerAccountId: input.providerAccountId,
        providerLeadId: input.providerLeadId,
        formId: input.formId,
        formName: input.formName,
        pageId: input.pageId,
        platform: input.platform,
        isOrganic: input.isOrganic,
        origin: input.origin,
      },
      landingPageUrl: n.landingPageUrl,
      referrer: n.referrer,
      utm: n.utm,
      clickIds: n.clickIds,
      touchpoints: [n.touchpoint],
      manualAttribution: context.manualAttribution && context.actorUserId ? { ...context.manualAttribution, assignedBy: context.actorUserId, assignedAt: now } : null,
      consent: { ...input.consent, capturedAt: input.consent.marketing === 'UNKNOWN' ? null : input.submittedAt },
      communicationPreferences: { email: input.communicationPreferences?.email ?? null, phone: input.communicationPreferences?.phone ?? null, sms: input.communicationPreferences?.sms ?? null },
      ownerId: context.ownerId ?? null,
      customFields: input.customFields,
      submissions: [submission],
      providerLeadKeys: n.providerLeadKey ? [n.providerLeadKey] : [],
      duplicate: { status: candidates.length ? 'POSSIBLE' : 'NONE', candidates, mergedIntoId: null, resolvedBy: null, resolvedAt: null },
      submittedAt: input.submittedAt,
      receivedAt: context.receivedAt ?? now,
      createdBy: context.actorUserId,
      createdVia: context.createdVia,
      isTest: input.isTest,
      erasedAt: null,
      version: 0,
    };
    draft.attribution = await this.attribution.compute(scope, draft, settings, now);
    await LeadModel.create([draft], { session });
    // A possible duplicate does not take over identifiers owned by another lead.
    await this.claimIdentities(scope, leadId, [emailHash && !byEmail ? ['email', emailHash] : null, phoneHash && !byPhone ? ['phone', phoneHash] : null], session);
    return { outcome: candidates.length ? 'possible_duplicate' : 'created', leadId };
  }

  /**
   * Adds a submission to an existing lead. Existing values are never overwritten (a later
   * form cannot silently change a name or company); missing values are filled in. Every
   * submission, touchpoint and provider ID is kept, so no provenance or attribution evidence
   * is lost.
   */
  private mergeInto(lead: InstanceType<typeof LeadModel>, input: LeadInput, n: NormalizedLead, submission: LeadSubmission) {
    for (const [key, value] of Object.entries(n.contact) as Array<[keyof typeof n.contact, string | null]>) {
      if (value && !lead.contact[key]) lead.contact[key] = value;
    }
    if (!lead.message && n.message) lead.message = n.message;
    if (!lead.landingPageUrl && n.landingPageUrl) lead.landingPageUrl = n.landingPageUrl;
    if (!lead.referrer && n.referrer) lead.referrer = n.referrer;
    for (const [key, value] of Object.entries(input.customFields)) {
      if (!(key in (lead.customFields ?? {}))) lead.customFields = { ...lead.customFields, [key]: value };
    }
    lead.markModified('customFields');
    // The most recent explicit consent decision wins over an older one; UNKNOWN never overrides.
    if (input.consent.marketing !== ('UNKNOWN' satisfies ConsentState)) {
      lead.consent = { ...input.consent, capturedAt: input.submittedAt };
    }
    lead.touchpoints.push(n.touchpoint);
    lead.submissions.push(submission);
    if (n.providerLeadKey) lead.providerLeadKeys.push(n.providerLeadKey);
    if (input.submittedAt < lead.submittedAt) lead.submittedAt = input.submittedAt;
    lead.isTest = lead.isTest && input.isTest;
    lead.version += 1;
  }

  private async claimIdentities(scope: TenantScope, leadId: Types.ObjectId, keys: Array<['email' | 'phone', string] | null>, session: ClientSession) {
    const docs = keys.filter((k): k is ['email' | 'phone', string] => Boolean(k)).map(([kind, valueHash]) => ({ organizationId: scope.organizationId, kind, valueHash, leadId }));
    if (docs.length) await LeadIdentityModel.insertMany(docs, { session });
  }

  private async recordAudit(scope: TenantScope, input: LeadInput, context: IngestionContext, result: IngestionResult) {
    // Manual entries are audited by the caller with the request context (IP, request ID).
    if (result.outcome === 'duplicate_delivery' || context.createdVia === 'manual') return;
    // Metadata carries identifiers and categories only — never personal data.
    const metadata = { sourceType: input.sourceType, provider: input.provider, outcome: result.outcome, eventId: context.eventId ? String(context.eventId) : null, sourceId: input.sourceId ? String(input.sourceId) : null };
    const action = result.outcome === 'merged' ? AUDIT_ACTIONS.LEAD_MERGE_SUBMISSION : context.createdVia === 'import' ? AUDIT_ACTIONS.LEAD_IMPORT : AUDIT_ACTIONS.LEAD_INGEST;
    await this.audit.record({
      action,
      resourceType: 'Lead',
      resourceId: result.leadId,
      organizationId: scope.organizationId,
      actorUserId: context.actorUserId,
      ...(context.actorUserId ? {} : { actorType: 'system' as const }),
      metadata,
    });
  }
}
