import type { Request } from 'express';
import { Types } from 'mongoose';
import {
  allocationsMinor,
  AUDIT_ACTIONS,
  budgetChecks,
  campaignChecks,
  forecast,
  META_AD_OBJECTIVES,
  META_ALL_LISTINGS,
  META_CONVERSION_LOCATIONS,
  META_LAUNCH_CONFIRMATIONS,
  META_LIMITS,
  META_OPTIMIZATION_GOALS,
  META_PLACEMENTS,
  META_SPECIAL_CATEGORIES,
  OBJECTIVE_TYPE_DEFS,
  PERMISSIONS,
  RESEARCH_TYPE_DEFS,
  scenarioTotalMinor,
  SENSITIVE_TARGETING,
  summarizeChecks,
  totalPlannedMinor,
  trackedUrl,
  durationDays,
  type MetaAudience,
  type MetaBudget,
  type MetaCheck,
  type MetaConfiguration,
  type MetaCreative,
  type ResearchKind,
} from '@mp/shared';
import type { ObjectiveDto } from '@mp/types';
import type { MetaMeasurementNoteInput, MetaMeasurementQuery, MetaOpportunityListQuery, MetaStrategyInput, MetaTargetInput } from '@mp/validators';
import type { AppContext } from '../../app-context';
import { AppError, Errors } from '../../lib/errors';
import { paginationMeta } from '../../lib/http';
import type { AiModule } from '../ai/ai.routes';
import { AiTaskModel } from '../ai/models/runtime.models';
import { approvalDto, CampaignApprovalGate, type GateAdapter } from '../approvals/gate';
import { has, type AiActor } from '../ai/runtime/tenant';
import type { TenantContext } from '../../middleware/organization-context';
import { buildEvidencePack } from '../blogs/pack';
import { crmViewer } from '../crm/access';
import { ContentContextBuilder } from '../content-studio/context';
import { AdAccountModel, type AdAccount } from '../integrations/models/ad-account.model';
import { CampaignModel, type Campaign } from '../integrations/models/ad-entities.model';
import { attachOpportunityToStep } from '../objectives/attach-opportunity';
import { ObjectiveService, type Actor as ObjectiveActor } from '../objectives/objective.service';
import { AnalyticsService } from '../performance/analytics/analytics.service';
import { ResearchService, type ResearchActor } from '../research/research.service';
import { UserModel } from '../users/user.model';
import { metaCopyCsv, metaFileStem } from './export';
import { metaStrategyInputSchema } from './agent';
import { availableAssets, creativeReadiness, metaHistory } from './data';
import { MetaCampaignPlanModel, MetaOpportunityModel, type MetaApprovalScope, type MetaCampaignPlan, type MetaOpportunity } from './models';
import { MetaOpportunityGenerator } from './opportunities';
import { recommendPlan } from './recommend';
import { APPROVAL_STEP, budgetHash, budgetMaterial, budgetTerms, campaignHash, ensurePlan, getPlan, scopeHash, writePart, writeStrategy, type ApprovalState, type PlanPartName } from './plan';
import { sameCampaignName } from '@mp/shared';

const P = PERMISSIONS;
const iso = (d: Date | null | undefined) => (d ? new Date(d).toISOString() : null);
const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export type MetaActor = ResearchActor;

/** Compact copy of an opportunity kept on the objective's step (the full record stays in its own collection). */
function compact(o: MetaOpportunity) {
  return {
    id: String(o._id), title: o.title, topic: o.topic, themeId: o.themeId, campaignType: o.campaignType, objective: o.objective, funnel: o.funnel, country: o.country, city: o.city, university: o.university, runIn: o.runIn ?? [], allListings: o.allListings ?? false, audience: o.audience, segment: o.segment, intake: o.intake,
    suggestion: o.suggestion, rationale: o.rationale, evidence: o.evidence.slice(0, 8), hasPerformanceEvidence: o.hasPerformanceEvidence, missing: o.missing.slice(0, 8), limitations: o.limitations, researchSessionIds: o.researchSessionIds, support: o.support, generatedAt: iso(o.generatedAt),
  };
}
type Compact = ReturnType<typeof compact>;
export function opportunityDto(o: MetaOpportunity) {
  return { ...compact(o), evidence: o.evidence, missing: o.missing, status: o.status, objectiveId: o.objectiveId ? String(o.objectiveId) : null, supportScore: o.supportScore, batchId: o.batchId, target: o.target };
}

/**
 * The Meta campaign objective service. It plans a campaign as a LOCAL DRAFT (strategy, audiences, budget, creatives and
 * the campaign / ad set / ad hierarchy), runs it through the Phase 2 review, then through a separate budget approval, and
 * prepares it for a person to create in Meta Ads Manager. It has no code path that creates, changes or launches anything in
 * Meta, and no approval here spends money. Approval state is always computed from the server's own ledger and the current
 * content, never from editable step data.
 */
export class MetaCampaignService {
  readonly research: ResearchService;
  readonly objectives: ObjectiveService;
  private readonly analytics: AnalyticsService;
  private readonly generator: MetaOpportunityGenerator;
  private static listening = false;
  private readonly gate: CampaignApprovalGate<MetaCampaignPlan>;

  constructor(private readonly ctx: AppContext, private readonly ai: AiModule) {
    this.research = new ResearchService(ctx, ai);
    this.objectives = new ObjectiveService(ctx);
    this.analytics = new AnalyticsService(ctx);
    this.generator = new MetaOpportunityGenerator(this.research);
    this.gate = new CampaignApprovalGate(ctx, this.objectives, this.adapter());
    if (!MetaCampaignService.listening) {
      MetaCampaignService.listening = true;
      this.gate.register();
      ObjectiveService.completionGuards.push(async (e) => {
        if (e.type !== 'META_CAMPAIGN') return;
        await this.guardCompletion(e.objectiveId, e.stepId, e.actor);
      });
    }
  }

  // ── Actors and guards ──────────────────────────────────────────────────

  private aiActor = (a: MetaActor): AiActor => ({ tenant: a.tenant, viewer: crmViewer(a.tenant, a.userId), userId: a.userId });
  private objActor = (a: MetaActor): ObjectiveActor => ({ tenant: a.tenant, userId: a.userId });
  private assert(a: MetaActor, p: (typeof P)[keyof typeof P]) {
    if (!has(a.tenant, p)) throw Errors.forbidden('You do not have permission for this');
  }
  private async metaObjective(a: MetaActor, id: string): Promise<ObjectiveDto> {
    this.assert(a, OBJECTIVE_TYPE_DEFS.META_CAMPAIGN.permissions.read);
    const o = await this.objectives.get(this.objActor(a), id);
    if (o.type !== 'META_CAMPAIGN') throw Errors.notFound('Meta campaign objective');
    return o;
  }
  private out = (o: ObjectiveDto, step: string) => (o.steps.find((s) => s.id === step)?.output ?? {}) as Record<string, unknown>;
  private async editable(a: MetaActor, id: string): Promise<ObjectiveDto> {
    const o = await this.metaObjective(a, id);
    this.assert(a, P.CAMPAIGNS_UPDATE);
    if (o.status === 'WAITING_REVIEW') throw Errors.conflict('A review is pending. Decide it or withdraw it before changing the campaign.');
    if (!o.allowed.edit) throw Errors.forbidden('You cannot change this objective right now');
    return o;
  }
  private today = (t: TenantContext) => new Intl.DateTimeFormat('en-CA', { timeZone: t.organization.timezone || 'UTC', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());

  // ── Opportunities ──────────────────────────────────────────────────────

  async generateOpportunities(req: Request, a: MetaActor, target: MetaTargetInput) {
    this.assert(a, P.CAMPAIGNS_UPDATE);
    const docs = await this.generator.generate(a.tenant.organizationId, a.userId, target, { leads: has(a.tenant, P.LEADS_READ) }, this.today(a.tenant));
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.META_OPPORTUNITIES, resourceType: 'MetaOpportunity', resourceId: docs[0]?._id ?? new Types.ObjectId(), metadata: { count: docs.length } });
    return { batchId: docs[0]?.batchId ?? null, items: docs.map(opportunityDto) };
  }

  async listOpportunities(a: MetaActor, q: MetaOpportunityListQuery) {
    this.assert(a, P.CAMPAIGNS_READ);
    const org = a.tenant.organizationId;
    const batches = await MetaOpportunityModel.aggregate<{ _id: string; at: Date; n: number }>([{ $match: { organizationId: org } }, { $group: { _id: '$batchId', at: { $max: '$generatedAt' }, n: { $sum: 1 } } }, { $sort: { at: -1 } }, { $limit: 10 }]);
    const batchId = q.batchId ?? batches[0]?._id;
    const filter: Record<string, unknown> = { organizationId: org, ...(batchId && { batchId }) };
    if (q.country) filter.country = { $regex: `^${escapeRegex(q.country)}$`, $options: 'i' };
    if (q.city) filter.city = { $regex: `^${escapeRegex(q.city)}$`, $options: 'i' };
    filter.status = q.status ?? { $ne: 'DISMISSED' };
    if (q.support) filter.support = q.support;
    if (q.campaignType) filter.campaignType = q.campaignType;
    if (q.q) filter.$or = [{ title: { $regex: escapeRegex(q.q), $options: 'i' } }, { topic: { $regex: escapeRegex(q.q), $options: 'i' } }];
    const sort: Record<string, 1 | -1> = q.sort === 'title' ? { title: 1 } : q.sort === 'newest' ? { generatedAt: -1 } : { supportScore: -1, title: 1 };
    const [rows, total] = await Promise.all([MetaOpportunityModel.find(filter).sort(sort).skip((q.page - 1) * q.limit).limit(q.limit).lean<MetaOpportunity[]>(), MetaOpportunityModel.countDocuments(filter)]);
    return { items: rows.map(opportunityDto), meta: { pagination: paginationMeta(q.page, q.limit, total) }, batchId: batchId ?? null, batches: batches.map((b) => ({ id: b._id, generatedAt: iso(b.at)!, count: b.n })) };
  }

  private async opportunity(a: MetaActor, id: string): Promise<MetaOpportunity> {
    this.assert(a, P.CAMPAIGNS_READ);
    const o = await MetaOpportunityModel.findOne({ _id: id, organizationId: a.tenant.organizationId }).lean<MetaOpportunity>();
    if (!o) throw Errors.notFound('Opportunity');
    return o;
  }

  async setOpportunityStatus(a: MetaActor, id: string, status: MetaOpportunity['status']) {
    const o = await this.opportunity(a, id);
    this.assert(a, P.CAMPAIGNS_UPDATE);
    const u = await MetaOpportunityModel.findOneAndUpdate({ _id: o._id, organizationId: a.tenant.organizationId }, { $set: { status } }, { returnDocument: 'after' }).lean<MetaOpportunity>();
    return opportunityDto(u!);
  }

  async attachOpportunity(req: Request, a: MetaActor, opportunityId: string, objectiveId: string) {
    const o = await this.opportunity(a, opportunityId);
    const current = await this.editable(a, objectiveId);
    const dto = await attachOpportunityToStep(this.objectives, req, this.objActor(a), current, { target: o.target, output: { opportunity: compact(o), opportunityId: String(o._id), selectedAt: new Date().toISOString() }, label: `Campaign opportunity: ${o.title}`, note: `${o.suggestion}` });
    await MetaOpportunityModel.updateOne({ _id: o._id, organizationId: a.tenant.organizationId }, { $set: { status: 'SAVED', objectiveId: new Types.ObjectId(objectiveId) } });
    return dto;
  }

  async createObjectiveFromOpportunity(req: Request, a: MetaActor, opportunityId: string) {
    const o = await this.opportunity(a, opportunityId);
    this.assert(a, P.CAMPAIGNS_UPDATE);
    const created = await this.objectives.create(req, this.objActor(a), { type: 'META_CAMPAIGN', title: o.title.slice(0, 160), description: o.suggestion.slice(0, 400) });
    return this.attachOpportunity(req, a, opportunityId, created.id);
  }

  // ── Objective list ─────────────────────────────────────────────────────

  /** Both approval states and launch preparation for several objectives. Ids of other organizations are ignored. */
  async statuses(a: MetaActor, ids: string[]) {
    this.assert(a, P.CAMPAIGNS_READ);
    const org = a.tenant.organizationId;
    const plans = await MetaCampaignPlanModel.find({ organizationId: org, objectiveId: { $in: ids.map((x) => new Types.ObjectId(x)) } }).lean<MetaCampaignPlan[]>();
    const items = await Promise.all(
      plans.map(async (plan) => {
        const objectiveId = String(plan.objectiveId);
        const { campaign, budget } = await this.approvals(org, plan, objectiveId);
        const r = campaign.status === 'APPROVED' && budget.status === 'APPROVED' ? await this.readiness(a.tenant, objectiveId, plan) : null;
        const launch: 'NOT_READY' | 'READY' | 'PREPARED' = r?.ready ? (r.preparation?.current ? 'PREPARED' : 'READY') : 'NOT_READY';
        return { objectiveId, campaign: campaign.status, budget: budget.status, launch };
      }),
    );
    return { items };
  }

  // ── Research ───────────────────────────────────────────────────────────

  async startResearch(req: Request, a: MetaActor, objectiveId: string) {
    const o = await this.editable(a, objectiveId);
    const opp = this.out(o, 'opportunity').opportunity as Compact | undefined;
    if (!opp) throw Errors.conflict('Select an opportunity first.');
    const availability = await this.research.availability(a);
    const about = opp.university ?? opp.city ?? opp.country ?? '';
    const place = opp.allListings ? META_ALL_LISTINGS : about;
    const kind: ResearchKind = opp.university ? 'UNIVERSITY_MARKET' : opp.city ? 'CITY' : 'COUNTRY';
    const where = { country: opp.country ?? undefined, city: opp.city ?? undefined };
    // The audience is studied where the ads run; everything else is about what they advertise.
    const runIn = opp.runIn ?? [];
    const audienceWhere = runIn.length ? { country: runIn.find((r) => r.type === 'COUNTRY')?.value, city: runIn.find((r) => r.type === 'CITY')?.value } : where;
    const audienceFor = runIn.length ? `in ${runIn.map((r) => r.value).join(', ')}; about ${place}` : place;
    const wanted: Array<{ type: ResearchKind; title: string; context: Record<string, unknown> }> = [
      // A campaign about all listings has no single market to research.
      ...(opp.allListings ? [] : [{ type: kind, title: `${RESEARCH_TYPE_DEFS[kind].label}: ${place}`, context: { ...where, university: opp.university ?? undefined, topic: opp.topic } }]),
      { type: 'AUDIENCE', title: `Audience: ${opp.audience} (${audienceFor})`, context: { topic: `${opp.audience} (${audienceFor})`.slice(0, 200), ...audienceWhere } },
      { type: 'COMPETITOR_ADS', title: `Competitor Meta ads: ${place}`, context: { topic: `student accommodation ${about}`.trim(), ...where } },
      { type: 'CAMPAIGN', title: `Campaign intelligence: ${opp.title}`, context: { topic: `${opp.topic} ${about}`.trim(), ...where } },
    ];
    if (opp.intake && (opp.country || opp.university)) wanted.push({ type: 'INTAKE', title: `Intake: ${opp.university ?? opp.country}`, context: { country: opp.country ?? undefined, university: opp.university ?? undefined } });
    const existing = await this.research.list(a, { objectiveId, stepId: 'research', page: 1, limit: 50, sort: undefined } as never).catch(() => ({ items: [] as Array<{ title: string }> }));
    const have = new Set(existing.items.map((s) => s.title));
    const started: Array<{ id: string; title: string; type: ResearchKind }> = [];
    const skipped: Array<{ type: ResearchKind; reason: string }> = [];
    for (const w of wanted) {
      const title = w.title.slice(0, 160);
      if (have.has(title)) {
        skipped.push({ type: w.type, reason: 'Already started for this objective.' });
        continue;
      }
      const info = availability.types.find((t) => t.type === w.type);
      if (!info?.willRun.length) {
        const why = availability.capabilities.filter((c) => info?.unavailable.includes(c.capability)).map((c) => c.reason).filter(Boolean)[0];
        skipped.push({ type: w.type, reason: why ?? 'No provider can run this research.' });
        continue;
      }
      const s = await this.research.create(req, a, { type: w.type, title, context: w.context as never, objective: { objectiveId, stepId: 'research' }, synthesize: false } as never);
      started.push({ id: s.id, title: s.title, type: w.type });
    }
    if (started.length) {
      const ids = [...new Set([...(((this.out(o, 'research').researchSessionIds as string[] | undefined) ?? [])), ...started.map((x) => x.id)])].slice(0, 20);
      await this.objectives.recordStepOutput(req, this.objActor(a), objectiveId, 'research', { researchSessionIds: ids }, { type: 'STEP_SAVED', text: `Started ${started.length} research session${started.length === 1 ? '' : 's'}` }).catch(() => undefined);
    }
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.META_RESEARCH, resourceType: 'ObjectiveInstance', resourceId: new Types.ObjectId(objectiveId), metadata: { started: started.length, skipped: skipped.length } });
    return { started, skipped };
  }

  // ── Strategy ───────────────────────────────────────────────────────────

  async generateStrategy(req: Request, a: MetaActor, objectiveId: string, section?: string) {
    const o = await this.editable(a, objectiveId);
    if (!this.out(o, 'opportunity').opportunity) throw Errors.conflict('Select an opportunity first.');
    const plan = await getPlan(a.tenant.organizationId, objectiveId);
    if (section && !plan?.strategy) throw Errors.conflict('Create the strategy first; sections can be regenerated after that.');
    if ((this.out(o, 'strategy').strategyMeta as { status?: string } | undefined)?.status === 'PENDING') throw Errors.conflict('A strategy is already being generated.');
    const availability = await this.ai.orchestrator.availability(a.tenant.organizationId, 'content', 'META_STRATEGY');
    if (!availability.ok) throw new AppError(409, 'CONFLICT', availability.reason ?? 'No AI provider is available.');
    // The pending marker goes in before the job starts, so it can never overwrite what the job reports.
    await this.objectives.saveStep(req, this.objActor(a), objectiveId, 'strategy', { output: { ...this.out(o, 'strategy'), strategyMeta: { status: 'PENDING', taskId: null, at: new Date().toISOString(), section: section ?? null } }, material: false });
    let task;
    try {
      task = await this.ai.orchestrator.submit(req, this.aiActor(a), 'META_STRATEGY', metaStrategyInputSchema.parse({ objectiveId, ...(section && { section }), requestId: new Types.ObjectId().toString() }));
    } catch (e) {
      await this.objectives.recordStepOutput(null, this.objActor(a), objectiveId, 'strategy', { strategyMeta: { status: 'FAILED', error: 'The request could not be started.' } });
      throw e;
    }
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.META_STRATEGY, resourceType: 'ObjectiveInstance', resourceId: new Types.ObjectId(objectiveId), metadata: { taskId: String(task._id), section: section ?? null } });
    return { taskId: String(task._id) };
  }

  async strategyStatus(a: MetaActor, objectiveId: string) {
    const o = await this.metaObjective(a, objectiveId);
    const meta = (this.out(o, 'strategy').strategyMeta ?? null) as { status?: string; taskId?: string | null; error?: string; at?: string } | null;
    if (meta?.status !== 'PENDING') return { meta };
    // The pending marker is written before the job exists, so the job is found by what it was asked to do.
    const filter = meta.taskId ? { _id: meta.taskId } : { kind: 'META_STRATEGY' as const, 'input.objectiveId': objectiveId, ...(meta.at && { createdAt: { $gte: new Date(meta.at) } }) };
    const task = await AiTaskModel.findOne({ ...filter, organizationId: a.tenant.organizationId }, { status: 1, error: 1 }).sort({ createdAt: -1 }).lean<{ _id: Types.ObjectId; status: string; error?: { message?: string } | null }>();
    const found = { ...meta, taskId: meta.taskId ?? (task ? String(task._id) : null) };
    if (task && (task.status === 'FAILED' || task.status === 'CANCELLED')) {
      const next = { ...found, status: 'FAILED', error: task.status === 'CANCELLED' ? 'The strategy was cancelled.' : (task.error?.message ?? 'The strategy could not be generated.') };
      if (o.allowed.edit) await this.objectives.recordStepOutput(null, this.objActor(a), objectiveId, 'strategy', { strategyMeta: next }).catch(() => undefined);
      return { meta: next };
    }
    return { meta: found };
  }

  // ── The plan ───────────────────────────────────────────────────────────

  private async audit(req: Request, id: string, part: string, metadata: Record<string, unknown> = {}) {
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.META_PLAN, resourceType: 'MetaCampaignPlan', resourceId: new Types.ObjectId(id), metadata: { part, ...metadata } });
  }

  async saveStrategy(req: Request, a: MetaActor, objectiveId: string, strategy: MetaStrategyInput, version: number) {
    await this.editable(a, objectiveId);
    const plan = await getPlan(a.tenant.organizationId, objectiveId);
    const source = plan?.strategy?.source === 'ai' || plan?.strategy?.source === 'ai-edited' ? 'ai-edited' : 'manual';
    await writeStrategy(this.objectives, req, this.objActor(a), objectiveId, strategy, { reason: plan?.strategy ? 'Edited by a person' : 'Written by hand', source, evidence: plan?.strategy?.evidence ?? [], expectedVersion: version });
    await this.audit(req, objectiveId, 'strategy');
    return this.workspace(a, objectiveId);
  }

  /** Links research sessions of this objective to the strategy as its evidence. */
  async attachEvidence(req: Request, a: MetaActor, objectiveId: string, sessionIds: string[]) {
    await this.editable(a, objectiveId);
    const plan = await getPlan(a.tenant.organizationId, objectiveId);
    if (!plan?.strategy) throw Errors.conflict('Create the strategy first.');
    const linked = await this.research.list(a, { objectiveId, page: 1, limit: 50 } as never).catch(() => ({ items: [] as Array<{ id: string; title: string }> }));
    const chosen = sessionIds.map((id) => linked.items.find((s) => s.id === id));
    if (chosen.some((s) => !s)) throw Errors.badRequest('Only research linked to this objective can be attached.');
    const kept = (plan.strategy.evidence as Array<{ kind: string; sessionId: string }>).filter((e) => e.kind !== 'session');
    const evidence = [...kept, ...chosen.map((s) => ({ kind: 'session', sessionId: s!.id, refId: s!.id, label: s!.title, url: null }))];
    await writeStrategy(this.objectives, req, this.objActor(a), objectiveId, plan.strategy.value, { reason: 'Attached research', source: plan.strategy.source, evidence });
    await this.audit(req, objectiveId, 'evidence', { sessions: sessionIds.length });
    return this.workspace(a, objectiveId);
  }

  async saveAudiences(req: Request, a: MetaActor, objectiveId: string, audiences: MetaAudience[], version: number) {
    await this.editable(a, objectiveId);
    // Sensitive characteristics and people under 18 are refused outright; other policy rules are checks on the draft.
    for (const x of audiences) {
      if (x.ageMin < 18) throw Errors.badRequest(`${x.name}: this planner does not target people under 18.`);
      if (x.ageMax < x.ageMin) throw Errors.badRequest(`${x.name}: the maximum age is below the minimum.`);
      const bad = [...x.interests, ...x.behaviors, ...x.exclusions, x.name, x.retargeting, ...x.customAudiences.map((c) => c.label), ...x.lookalikes.map((c) => c.label)].find((t) => SENSITIVE_TARGETING.test(t));
      if (bad) throw Errors.badRequest(`${x.name}: targeting must not refer to sensitive personal characteristics (“${bad.slice(0, 80)}”).`);
    }
    await writePart(this.objectives, req, this.objActor(a), objectiveId, 'audiences', audiences, { reason: 'Edited by a person', expectedVersion: version });
    await this.audit(req, objectiveId, 'audiences', { count: audiences.length });
    return this.workspace(a, objectiveId);
  }

  async saveBudget(req: Request, a: MetaActor, objectiveId: string, budget: MetaBudget, version: number) {
    await this.editable(a, objectiveId);
    if ((durationDays(budget.startDate, budget.endDate) ?? 0) > META_LIMITS.maxDurationDays) throw Errors.badRequest(`A campaign plan covers at most ${META_LIMITS.maxDurationDays} days.`);
    await writePart(this.objectives, req, this.objActor(a), objectiveId, 'budget', budget, { reason: 'Edited by a person', expectedVersion: version });
    await this.audit(req, objectiveId, 'budget', { amount: budget.amount, currency: budget.currency, type: budget.budgetType });
    return this.workspace(a, objectiveId);
  }

  async saveCreatives(req: Request, a: MetaActor, objectiveId: string, creatives: MetaCreative[], version: number) {
    await this.editable(a, objectiveId);
    // Ownership: a linked asset must exist in this organization. Whether it is ready is checked separately.
    const readiness = await creativeReadiness(a.tenant.organizationId, creatives);
    const foreign = readiness.find((r) => /was not found/.test(r.reason));
    if (foreign) throw Errors.badRequest(`${creatives.find((c) => c.key === foreign.key)?.name}: ${foreign.reason}`);
    await writePart(this.objectives, req, this.objActor(a), objectiveId, 'creatives', creatives, { reason: 'Edited by a person', expectedVersion: version });
    await this.audit(req, objectiveId, 'creatives', { count: creatives.length });
    return this.workspace(a, objectiveId);
  }

  async saveConfiguration(req: Request, a: MetaActor, objectiveId: string, configuration: MetaConfiguration, version: number) {
    await this.editable(a, objectiveId);
    await writePart(this.objectives, req, this.objActor(a), objectiveId, 'configuration', configuration, { reason: 'Edited by a person', expectedVersion: version });
    await this.audit(req, objectiveId, 'configuration', { adSets: configuration.adSets.length, ads: configuration.ads.length });
    return this.workspace(a, objectiveId);
  }

  async restore(req: Request, a: MetaActor, objectiveId: string, part: PlanPartName, versionNumber: number) {
    await this.editable(a, objectiveId);
    const plan = await getPlan(a.tenant.organizationId, objectiveId);
    const current = plan?.[part];
    const v = current?.versions.find((x) => x.number === versionNumber);
    if (!current || !v) throw Errors.notFound('Version');
    const reason = `Restored version ${versionNumber}`;
    if (part === 'strategy') await writeStrategy(this.objectives, req, this.objActor(a), objectiveId, v.value as never, { reason, source: 'restored', evidence: plan!.strategy!.evidence });
    else await writePart(this.objectives, req, this.objActor(a), objectiveId, part, v.value, { reason });
    await this.audit(req, objectiveId, part, { restored: versionNumber });
    return this.workspace(a, objectiveId);
  }

  async assets(a: MetaActor, objectiveId: string) {
    await this.metaObjective(a, objectiveId);
    this.assert(a, P.CONTENT_READ);
    return availableAssets(a.tenant.organizationId);
  }

  // ── Checks ─────────────────────────────────────────────────────────────

  private async accounts(org: Types.ObjectId) {
    const rows = await AdAccountModel.find({ organizationId: org, provider: 'META_ADS', archivedAt: null }, { name: 1, currency: 1, selected: 1, performanceSync: 1, testAccount: 1 }).limit(20).lean<AdAccount[]>();
    return rows.map((r) => ({ id: String(r._id), name: r.name, currency: r.currency, selected: r.selected, testAccount: r.testAccount, lastPerformanceSyncAt: iso(r.performanceSync?.lastSuccessfulAt ?? null) }));
  }

  private async checks(tenant: TenantContext, objectiveId: string, plan: MetaCampaignPlan | null) {
    const org = tenant.organizationId;
    const creatives = plan?.creatives?.value ?? [];
    const [readiness, settings, pack, accounts] = await Promise.all([creativeReadiness(org, creatives), new ContentContextBuilder(this.ctx).settings(org).catch(() => null), buildEvidencePack(org, objectiveId, 'META_CAMPAIGN'), this.accounts(org)]);
    // Competitor ad text is left out: a figure in someone else's ad does not support a figure in ours.
    const recorded = ((pack?.opportunity?.evidence ?? []) as Array<{ kind?: string }>).filter((e) => e.kind !== 'AD_LIBRARY');
    const evidenceText = [JSON.stringify(plan?.strategy?.value ?? {}), JSON.stringify({ ...pack?.opportunity, evidence: recorded }), ...(pack?.sources.map((s) => `${s.title} ${s.excerpt ?? ''}`) ?? []), ...(pack?.findings.map((f) => f.text) ?? []), ...(pack?.intake.map((i) => i.window) ?? [])].join(' ');
    const checks = campaignChecks(
      { strategy: plan?.strategy?.value ?? null, audiences: plan?.audiences?.value ?? [], budget: plan?.budget?.value ?? null, creatives, configuration: plan?.configuration?.value ?? null },
      { today: this.today(tenant), readiness, bannedPhrases: settings?.bannedPhrases ?? [], evidenceText },
    );
    const currency = plan?.budget?.value.currency;
    const known = [...new Set(accounts.map((x) => x.currency).filter(Boolean))];
    if (currency && known.length) checks.push({ id: 'account-currency', area: 'BUDGET', label: 'The budget currency matches a connected ad account', ok: known.includes(currency), severity: 'WARNING', detail: known.includes(currency) ? currency : `Connected Meta account currency: ${known.join(', ')}. The budget is in ${currency}.` });
    return { checks, summary: summarizeChecks(checks), readiness, accounts };
  }

  private approvals = (org: Types.ObjectId, plan: MetaCampaignPlan | null, objectiveId: string) => this.gate.states(org, plan, objectiveId);

  /** Everything the planning screens need, computed from the server's records. */
  async workspace(a: MetaActor, objectiveId: string) {
    const o = await this.metaObjective(a, objectiveId);
    const org = a.tenant.organizationId;
    const plan = await getPlan(org, objectiveId);
    const [{ checks, summary, readiness, accounts }, approvals, history] = await Promise.all([this.checks(a.tenant, objectiveId, plan), this.approvals(org, plan, objectiveId), metaHistory(org, this.today(a.tenant))]);
    const b = plan?.budget?.value ?? null;
    const totalMinor = b ? totalPlannedMinor(b) : null;
    const matching = history.find((h) => h.currency === b?.currency) ?? history[0] ?? null;
    const part = <T extends { version: number; value: unknown; updatedAt: string; versions: Array<{ number: number; at: string; reason: string }> }>(p: T | null | undefined) => (p ? { version: p.version, value: p.value as T['value'], updatedAt: p.updatedAt, versions: p.versions.map((v) => ({ number: v.number, at: v.at, reason: v.reason })).reverse() } : null);
    const research = await this.research.list(a, { objectiveId, page: 1, limit: 30 } as never).catch(() => ({ items: [] as Array<{ id: string; title: string; status: string }> }));
    return {
      editable: o.allowed.edit && has(a.tenant, P.CAMPAIGNS_UPDATE) && o.status !== 'WAITING_REVIEW',
      locked: o.status === 'WAITING_REVIEW',
      canApproveBudget: has(a.tenant, P.CAMPAIGNS_BUDGET_UPDATE),
      userId: String(a.userId),
      strategy: plan?.strategy ? { ...part(plan.strategy)!, source: plan.strategy.source, evidence: plan.strategy.evidence } : null,
      strategyMeta: (this.out(o, 'strategy').strategyMeta ?? null) as Record<string, unknown> | null,
      audiences: part(plan?.audiences),
      budget: part(plan?.budget),
      creatives: part(plan?.creatives),
      configuration: part(plan?.configuration),
      budgetSummary: b ? { totalMinor, days: durationDays(b.startDate, b.endDate), allocations: totalMinor ? allocationsMinor(totalMinor, b.allocations) : [], scenarios: b.scenarios.map((s) => ({ ...s, totalMinor: scenarioTotalMinor(s) })), checks: budgetChecks(b, this.today(a.tenant)) } : null,
      history: matching,
      forecast: b ? forecast(totalMinor, b.currency, matching, b.assumedMetrics) : null,
      scenarioForecasts: b ? b.scenarios.map((s) => ({ name: s.name, lines: forecast(scenarioTotalMinor(s), b.currency, matching, b.assumedMetrics) })) : [],
      checks, summary, readiness, accounts,
      approvals: { campaign: approvalDto(approvals.campaign), budget: approvalDto(approvals.budget) },
      research: research.items.map((s) => ({ id: s.id, title: s.title, status: s.status })),
    };
  }

  /** A prepared proposal for each planning step, from the saved plan and recorded data. Saves nothing. */
  async recommendations(a: MetaActor, objectiveId: string) {
    const o = await this.metaObjective(a, objectiveId);
    const org = a.tenant.organizationId;
    const [plan, accounts] = await Promise.all([getPlan(org, objectiveId), this.accounts(org)]);
    return recommendPlan({ org, today: this.today(a.tenant), title: o.title, opportunity: (this.out(o, 'opportunity').opportunity as Record<string, unknown> | undefined) ?? null, plan, accountCurrency: accounts.find((x) => x.currency)?.currency ?? null, canReadContent: has(a.tenant, P.CONTENT_READ) });
  }

  // ── Review and budget approval ─────────────────────────────────────────

  private async requestApproval(req: Request, a: MetaActor, objectiveId: string, scope: MetaApprovalScope, note?: string) {
    const o = await this.editable(a, objectiveId);
    return this.gate.request(req, this.objActor(a), o, scope, note);
  }

  requestReview = (req: Request, a: MetaActor, id: string, note?: string) => this.requestApproval(req, a, id, 'CAMPAIGN', note);
  requestBudgetApproval = (req: Request, a: MetaActor, id: string, note?: string) => this.requestApproval(req, a, id, 'BUDGET', note);

  /** The approver states they have read the risks of exactly this budget version. Required before they can approve it. */
  async acknowledgeRisks(req: Request, a: MetaActor, objectiveId: string, budgetVersion: number) {
    await this.metaObjective(a, objectiveId);
    await this.gate.acknowledge(req, this.objActor(a), objectiveId, budgetVersion);
    return this.workspace(a, objectiveId);
  }

  /** What the shared approval gate needs to know about a Meta plan. */
  private adapter(): GateAdapter<MetaCampaignPlan> {
    return {
      type: 'META_CAMPAIGN',
      load: getPlan,
      hash: scopeHash,
      deliverableStep: { CAMPAIGN: 'builder', BUDGET: 'budget' },
      approvalStep: APPROVAL_STEP,
      version: (scope, plan) => (scope === 'BUDGET' ? plan.budget : plan.configuration)?.version ?? null,
      nothingToApprove: { CAMPAIGN: 'Build the campaign first.', BUDGET: 'Plan the budget first.' },
      blockers: async (tenant, objectiveId, plan, scope) => {
        const found = scope === 'BUDGET' ? budgetChecks(plan.budget!.value, this.today(tenant)) : (await this.checks(tenant, objectiveId, plan)).checks;
        return found.filter((c) => !c.ok && c.severity === 'BLOCKER').map((c) => c.label);
      },
      snapshot: (scope, plan) => {
        if (scope === 'CAMPAIGN') return { strategyVersion: plan.strategy?.version ?? 0, audienceVersion: plan.audiences?.version ?? 0, budgetVersion: plan.budget?.version ?? 0, creativeVersion: plan.creatives?.version ?? 0, configurationVersion: plan.configuration!.version, campaignName: plan.configuration!.value.campaign.name };
        const b = plan.budget!.value;
        const total = totalPlannedMinor(b);
        return { ...budgetMaterial(plan)!, totalMinor: total, days: durationDays(b.startDate, b.endDate), allocationAmounts: total ? allocationsMinor(total, b.allocations) : [] };
      },
      audit: { actions: { CAMPAIGN: AUDIT_ACTIONS.META_REVIEW, BUDGET: AUDIT_ACTIONS.META_BUDGET_APPROVAL }, resourceType: 'MetaCampaignPlan' },
    };
  }

  private async guardCompletion(objectiveId: string, stepId: string, actor: ObjectiveActor) {
    const org = actor.tenant.organizationId;
    const plan = await getPlan(org, objectiveId);
    const need: Record<string, PlanPartName> = { strategy: 'strategy', audience: 'audiences', budget: 'budget', creative: 'creatives', builder: 'configuration' };
    const part = need[stepId];
    if (part) {
      const value = plan?.[part]?.value as unknown;
      if (!value || (Array.isArray(value) && !value.length)) throw Errors.conflict('Save this part of the plan before marking the step done.');
    }
    if (stepId === 'launch') {
      const r = await this.readiness(actor.tenant, objectiveId, plan);
      if (!r.ready || !r.preparation?.current) throw Errors.conflict('Record launch preparation for the approved versions first.');
    }
  }

  // ── Launch preparation ─────────────────────────────────────────────────

  private async readiness(tenant: TenantContext, objectiveId: string, plan: MetaCampaignPlan | null) {
    const org = tenant.organizationId;
    const [{ checks, accounts }, approvals] = await Promise.all([this.checks(tenant, objectiveId, plan), this.approvals(org, plan, objectiveId)]);
    const label = (s: ApprovalState) => ({ NONE: 'Not requested yet.', REQUESTED: 'Waiting for a decision.', REJECTED: 'Sent back.', STALE: 'The plan changed since it was approved.', APPROVED: `Approved by ${s.record?.approverName ?? 'a reviewer'}.` })[s.status];
    const items: MetaCheck[] = [
      { id: 'campaign-approval', area: 'CONFIGURATION', label: 'The campaign is approved in its current form', ok: approvals.campaign.status === 'APPROVED', severity: 'BLOCKER', detail: label(approvals.campaign) },
      { id: 'budget-approval', area: 'BUDGET', label: 'The budget is approved in its current form', ok: approvals.budget.status === 'APPROVED', severity: 'BLOCKER', detail: label(approvals.budget) },
      ...checks.filter((c) => !c.ok),
      { id: 'account', area: 'CONFIGURATION', label: 'A Meta ad account is connected', ok: accounts.length > 0, severity: 'WARNING', detail: accounts.length ? accounts.map((x) => x.name).join(', ') : 'No Meta ad account is connected here. You can still create the campaign in Ads Manager by hand.' },
    ];
    const last = plan?.preparations.at(-1) ?? null;
    const preparation = last ? { at: last.at, byName: last.byName, note: last.note, confirmations: last.confirmations, configurationVersion: last.configurationVersion, budgetVersion: last.budgetVersion, current: last.configurationHash === (await campaignHash(org, plan)) && last.budgetHash === budgetHash(plan) && approvals.campaign.status === 'APPROVED' && approvals.budget.status === 'APPROVED' } : null;
    return { ready: !items.some((c) => !c.ok && c.severity === 'BLOCKER'), items, preparation, approvals, history: (plan?.preparations ?? []).map((p) => ({ at: p.at, byName: p.byName, configurationVersion: p.configurationVersion, budgetVersion: p.budgetVersion })).reverse() };
  }

  async launch(a: MetaActor, objectiveId: string) {
    const o = await this.metaObjective(a, objectiveId);
    const plan = await getPlan(a.tenant.organizationId, objectiveId);
    const r = await this.readiness(a.tenant, objectiveId, plan);
    return {
      ready: r.ready, items: r.items, preparation: r.preparation, history: r.history,
      approvals: { campaign: approvalDto(r.approvals.campaign), budget: approvalDto(r.approvals.budget) },
      versions: { configuration: plan?.configuration?.version ?? 0, budget: plan?.budget?.version ?? 0 },
      canRecord: o.allowed.edit && has(a.tenant, P.CAMPAIGNS_UPDATE),
      created: plan?.created ?? null,
      campaignName: plan?.configuration?.value.campaign.name || o.title,
      notice: 'Nothing here creates or launches a campaign, and no money is spent. Create the campaign yourself in Meta Ads Manager.',
    };
  }

  async recordPreparation(req: Request, a: MetaActor, objectiveId: string, confirmations: string[], note?: string) {
    await this.editable(a, objectiveId);
    const org = a.tenant.organizationId;
    const plan = await getPlan(org, objectiveId);
    const r = await this.readiness(a.tenant, objectiveId, plan);
    if (!plan || !r.ready) throw Errors.conflict(`Not ready: ${r.items.filter((c) => !c.ok && c.severity === 'BLOCKER').slice(0, 4).map((c) => c.label).join('; ')}.`);
    const missing = META_LAUNCH_CONFIRMATIONS.filter((c) => !confirmations.includes(c.id));
    if (missing.length) throw Errors.badRequest(`Confirm every item: ${missing.map((m) => m.label).join(' ')}`);
    const by = (await UserModel.findById(a.userId, { name: 1 }).lean<{ name: string }>())?.name ?? null;
    const record = { at: new Date().toISOString(), by: String(a.userId), byName: by, note: note ?? null, confirmations: META_LAUNCH_CONFIRMATIONS.map((c) => c.id), configurationHash: await campaignHash(org, plan), budgetHash: budgetHash(plan), configurationVersion: plan.configuration!.version, budgetVersion: plan.budget!.version };
    await MetaCampaignPlanModel.updateOne({ _id: plan._id, organizationId: org }, { $set: { preparations: [...plan.preparations, record].slice(-20) }, $inc: { rev: 1 } });
    await this.objectives.recordStepOutput(req, this.objActor(a), objectiveId, 'launch', { preparation: { at: record.at, by: record.byName, configurationVersion: record.configurationVersion, budgetVersion: record.budgetVersion, createdInMeta: false } }, { type: 'STEP_SAVED', text: 'Recorded launch preparation. The campaign is created manually in Meta Ads Manager.' });
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.META_PREPARATION, resourceType: 'MetaCampaignPlan', resourceId: plan._id, metadata: { configurationVersion: record.configurationVersion, budgetVersion: record.budgetVersion } });
    return this.launch(a, objectiveId);
  }

  /** Records that a person created the campaign in Meta Ads Manager. Nothing is created or verified here. */
  async markCreated(req: Request, a: MetaActor, objectiveId: string, campaignName: string) {
    await this.editable(a, objectiveId);
    const org = a.tenant.organizationId;
    const plan = await getPlan(org, objectiveId);
    const r = await this.readiness(a.tenant, objectiveId, plan);
    if (!plan || !r.preparation?.current) throw Errors.conflict('Record launch preparation for the approved versions first.');
    const byName = (await UserModel.findById(a.userId, { name: 1 }).lean<{ name: string }>())?.name ?? null;
    const created = { at: new Date().toISOString(), byName, campaignName };
    await MetaCampaignPlanModel.updateOne({ _id: plan._id, organizationId: org }, { $set: { created: created }, $inc: { rev: 1 } });
    await this.objectives.recordStepOutput(req, this.objActor(a), objectiveId, 'launch', { created: { ...created }, createdInMeta: true }, { type: 'STEP_SAVED', text: `Marked “${campaignName.slice(0, 120)}” as created in Meta Ads Manager` });
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.META_PREPARATION, resourceType: 'MetaCampaignPlan', resourceId: plan._id, metadata: { event: 'marked_created' } });
    return this.launch(a, objectiveId);
  }

  async unmarkCreated(req: Request, a: MetaActor, objectiveId: string) {
    await this.editable(a, objectiveId);
    const org = a.tenant.organizationId;
    const plan = await getPlan(org, objectiveId);
    if (plan?.created) {
      await MetaCampaignPlanModel.updateOne({ _id: plan._id, organizationId: org }, { $set: { created: null }, $inc: { rev: 1 } });
      await this.objectives.recordStepOutput(req, this.objActor(a), objectiveId, 'launch', { created: null, createdInMeta: false }, { type: 'STEP_SAVED', text: 'Removed the “created” mark' });
      await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.META_PREPARATION, resourceType: 'MetaCampaignPlan', resourceId: plan._id, metadata: { event: 'unmarked_created' } });
    }
    return this.launch(a, objectiveId);
  }

  async export(req: Request, a: MetaActor, objectiveId: string, kind: 'configuration' | 'copy' | 'brief') {
    const o = await this.metaObjective(a, objectiveId);
    const org = a.tenant.organizationId;
    const plan = await getPlan(org, objectiveId);
    const c = plan?.configuration?.value;
    if (!plan || !c) throw Errors.conflict('Build the campaign before exporting it.');
    const approvals = await this.approvals(org, plan, objectiveId);
    const name = metaFileStem(c.campaign.name || o.title);
    const approved = approvals.campaign.status === 'APPROVED' && approvals.budget.status === 'APPROVED';
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.META_EXPORT, resourceType: 'MetaCampaignPlan', resourceId: plan._id, metadata: { kind, approved } });
    const header = { notice: 'LOCAL DRAFT exported from Pulse Grow. It has NOT been created in Meta Ads Manager. Create it there by hand.', approvals: { campaign: approvals.campaign.status, budget: approvals.budget.status, budgetApprovedBy: approvals.budget.status === 'APPROVED' ? approvals.budget.record?.approverName : null }, versions: { configuration: plan.configuration!.version, budget: plan.budget?.version ?? 0 }, exportedAt: new Date().toISOString() };
    const total = plan.budget ? totalPlannedMinor(plan.budget.value) : null;
    if (kind === 'configuration') {
      const body = { ...header, createdInMeta: false, campaign: c.campaign, budget: plan.budget ? { ...budgetTerms(plan), totalPlanned: total === null ? null : total / 100 } : null, adSets: c.adSets.map((s) => ({ ...s, audience: plan.audiences?.value.find((x) => x.key === s.audienceKey) ?? null, ads: c.ads.filter((x) => x.adSetKey === s.key).map((x) => ({ ...x, trackedUrl: trackedUrl(x.destinationUrl, x.utm), creative: plan.creatives?.value.find((y) => y.key === x.creativeKey) ?? null })) })) };
      return { contentType: 'application/json', filename: `${name}-draft.json`, content: JSON.stringify(body, null, 2) };
    }
    if (kind === 'copy') return { contentType: 'text/csv', filename: `${name}-copy.csv`, content: metaCopyCsv(plan, approved) };
    const readiness = await creativeReadiness(org, plan.creatives?.value ?? []);
    const lines = [
      `# ${c.campaign.name || o.title}`, '', `> ${header.notice}`, '', `Campaign approval: ${header.approvals.campaign}. Budget approval: ${header.approvals.budget}${header.approvals.budgetApprovedBy ? ` by ${header.approvals.budgetApprovedBy}` : ''}. Configuration v${header.versions.configuration}, budget v${header.versions.budget}.`, '',
      '## Campaign', `- Objective: ${META_AD_OBJECTIVES[c.campaign.objective]}`, `- Special ad category: ${META_SPECIAL_CATEGORIES[c.campaign.specialAdCategory]}`,
      ...(plan.budget ? [`- Budget: ${plan.budget.value.amount} ${plan.budget.value.currency} ${plan.budget.value.budgetType.toLowerCase()}, ${plan.budget.value.startDate} to ${plan.budget.value.endDate}, total ${total === null ? '—' : (total / 100).toFixed(2)} ${plan.budget.value.currency}`] : []), '',
      ...c.adSets.flatMap((s) => ['## Ad set: ' + (s.name || s.key), `- Audience: ${plan.audiences?.value.find((x) => x.key === s.audienceKey)?.name ?? '—'}`, `- Placements: ${s.placements.map((p) => META_PLACEMENTS[p]).join(', ')}`, `- Optimization: ${META_OPTIMIZATION_GOALS[s.optimizationGoal]}; conversion location: ${META_CONVERSION_LOCATIONS[s.conversionLocation]}`, `- Schedule: ${s.startDate} to ${s.endDate}`, '']),
      '## Creatives', ...(plan.creatives?.value ?? []).map((x) => `- ${x.name}: ${readiness.find((r) => r.key === x.key)?.ready ? 'asset ready' : 'ASSET NOT READY'} — ${readiness.find((r) => r.key === x.key)?.reason}`), '',
    ];
    return { contentType: 'text/markdown', filename: `${name}-brief.md`, content: lines.join('\n') };
  }

  // ── Measurement ────────────────────────────────────────────────────────

  async measurement(a: MetaActor, objectiveId: string, q: MetaMeasurementQuery) {
    const o = await this.metaObjective(a, objectiveId);
    const org = a.tenant.organizationId;
    const plan = await getPlan(org, objectiveId);
    const available = await CampaignModel.find({ organizationId: org, provider: 'META_ADS', removedAt: null }, { name: 1, objective: 1, status: 1, lastSyncedAt: 1 }).sort({ lastSyncedAt: -1 }).limit(100).lean<Campaign[]>();
    // Nothing is measured until a person says the campaign exists. Then campaigns with its name are found by themselves.
    const created = plan?.created ?? null;
    const matched = created ? (await CampaignModel.find({ organizationId: org, provider: 'META_ADS', removedAt: null }, { name: 1 }).limit(2000).lean<Array<Pick<Campaign, '_id' | 'name'>>>()).filter((c) => sameCampaignName(c.name, created.campaignName)).map((c) => c._id) : [];
    const linked = (plan?.linkedCampaignIds ?? []).filter((id) => available.some((c) => String(c._id) === String(id)));
    const shown = created ? [...new Set([...matched, ...linked].map(String))].slice(0, 10) : [];
    // A matched campaign can be older than the ones listed for linking.
    const missing = shown.filter((x) => !available.some((c) => String(c._id) === x));
    if (missing.length) available.push(...(await CampaignModel.find({ organizationId: org, _id: { $in: missing.map((x) => new Types.ObjectId(x)) } }).lean<Campaign[]>()));
    const query = { preset: q.preset, compare: q.compare === 'true', ...(q.from && { from: q.from }), ...(q.to && { to: q.to }) };
    const results = [];
    for (const id of shown) {
      const d = await this.analytics.campaignDetail(a.tenant, String(id), query as never);
      results.push({ campaignId: String(id), name: d.campaign.name, status: d.campaign.status, objective: d.campaign.objective, accountName: d.campaign.accountName, currency: d.kpis.currency, current: d.kpis.current, previous: d.kpis.previous, range: d.range, previousRange: d.previousRange, adSets: d.adGroups.slice(0, 20), ads: d.ads.slice(0, 40), lastSyncedAt: d.campaign.lastSyncedAt, metricsSyncedAt: d.campaign.metricsSyncedAt });
    }
    return {
      available: available.map((c) => ({ id: String(c._id), name: c.name, objective: c.objective, status: c.status, lastSyncedAt: iso(c.lastSyncedAt) })),
      created, matched: matched.map(String), linked: linked.map(String), results, notes: plan?.measurementNotes ?? [],
      source: available.length ? 'Synchronized from the connected Meta ad account.' : 'No Meta campaigns are synchronized. Connect a Meta ad account in Integrations to see results here.',
      editable: o.allowed.edit && has(a.tenant, P.CAMPAIGNS_UPDATE),
    };
  }

  /** Links synchronized Meta campaigns (created by a person in Ads Manager) to this objective for measurement. */
  async linkCampaigns(req: Request, a: MetaActor, objectiveId: string, campaignIds: string[]) {
    await this.editable(a, objectiveId);
    const org = a.tenant.organizationId;
    const found = await CampaignModel.countDocuments({ organizationId: org, provider: 'META_ADS', _id: { $in: campaignIds.map((x) => new Types.ObjectId(x)) } });
    if (found !== campaignIds.length) throw Errors.badRequest('Only synchronized Meta campaigns of this organization can be linked.');
    const plan = await ensurePlan(org, objectiveId, a.userId);
    await MetaCampaignPlanModel.updateOne({ _id: plan._id, organizationId: org }, { $set: { linkedCampaignIds: campaignIds.map((x) => new Types.ObjectId(x)) }, $inc: { rev: 1 } });
    await this.objectives.recordStepOutput(req, this.objActor(a), objectiveId, 'measurement', { linkedCampaigns: campaignIds }, { type: 'STEP_SAVED', text: `Linked ${campaignIds.length} Meta campaign${campaignIds.length === 1 ? '' : 's'} for measurement` });
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.META_MEASUREMENT, resourceType: 'MetaCampaignPlan', resourceId: plan._id, metadata: { linked: campaignIds.length } });
    return this.measurement(a, objectiveId, { preset: 'last_30_days', compare: 'true' });
  }

  async addMeasurementNote(req: Request, a: MetaActor, objectiveId: string, input: MetaMeasurementNoteInput) {
    await this.editable(a, objectiveId);
    const org = a.tenant.organizationId;
    const plan = await ensurePlan(org, objectiveId, a.userId);
    if (plan.measurementNotes.length >= META_LIMITS.notes) throw Errors.conflict('This objective holds the maximum number of notes.');
    const by = (await UserModel.findById(a.userId, { name: 1 }).lean<{ name: string }>())?.name ?? null;
    const note = { id: new Types.ObjectId().toString().slice(-10), at: new Date().toISOString(), observedOn: input.observedOn ?? null, by, note: input.note, metrics: (input.metrics as Record<string, number> | undefined) ?? null };
    await MetaCampaignPlanModel.updateOne({ _id: plan._id, organizationId: org }, { $set: { measurementNotes: [...plan.measurementNotes, note] }, $inc: { rev: 1 } });
    await this.objectives.recordStepOutput(req, this.objActor(a), objectiveId, 'measurement', { notes: plan.measurementNotes.length + 1 }, { type: 'STEP_SAVED', text: 'Added a manual measurement note' });
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.META_MEASUREMENT, resourceType: 'MetaCampaignPlan', resourceId: plan._id, metadata: { note: true } });
    return this.measurement(a, objectiveId, { preset: 'last_30_days', compare: 'true' });
  }

  /** Exposed for routes that need a fresh plan record. */
  planOf = async (a: MetaActor, objectiveId: string) => {
    await this.metaObjective(a, objectiveId);
    return ensurePlan(a.tenant.organizationId, objectiveId, a.userId);
  };
}
