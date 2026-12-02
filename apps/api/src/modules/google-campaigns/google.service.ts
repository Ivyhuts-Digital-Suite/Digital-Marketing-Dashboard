import type { Request } from 'express';
import { Types } from 'mongoose';
import {
  allocationsMinor,
  AUDIT_ACTIONS,
  durationDays,
  GOOGLE_IDEA_SOURCES,
  GOOGLE_LAUNCH_CONFIRMATIONS,
  GOOGLE_LIMITS,
  type GOOGLE_STRATEGY_SECTIONS,
  googleBudgetChecks,
  googleChecks,
  googleForecast,
  intentThemeKeywords,
  keywordProblem,
  negativeConflicts,
  normalizeKeyword,
  OBJECTIVE_TYPE_DEFS,
  parseCsv,
  PERMISSIONS,
  RESEARCH_TYPE_DEFS,
  scenarioTotalMinor,
  SENSITIVE_TARGETING,
  summarizeChecks,
  totalPlannedMinor,
  type GoogleAd,
  type GoogleAudience,
  type GoogleBudget,
  type GoogleCheck,
  type GoogleConfiguration,
  type GoogleGrouping,
  type GoogleIdeaSource,
  type GoogleKeyword,
  type GoogleKeywordSource,
  type GoogleLandingPage,
  type GoogleProposalKind,
  type ResearchKind,
} from '@mp/shared';
import type { ObjectiveDto } from '@mp/types';
import type { GoogleMeasurementNoteInput, GoogleMeasurementQuery, GoogleOpportunityListQuery, GoogleProposalDecision, GoogleStrategyInput, GoogleTargetInput } from '@mp/validators';
import type { AppContext } from '../../app-context';
import { AppError, Errors } from '../../lib/errors';
import { paginationMeta } from '../../lib/http';
import type { TenantContext } from '../../middleware/organization-context';
import type { AiModule } from '../ai/ai.routes';
import { AiTaskModel } from '../ai/models/runtime.models';
import { has, type AiActor } from '../ai/runtime/tenant';
import { approvalDto, CampaignApprovalGate, type ApprovalState, type GateAdapter } from '../approvals/gate';
import type { ApprovalScope } from '../approvals/ledger';
import { buildEvidencePack } from '../blogs/pack';
import { ContentContextBuilder } from '../content-studio/context';
import { crmViewer } from '../crm/access';
import { AdAccountModel, type AdAccount } from '../integrations/models/ad-account.model';
import { CampaignModel, type Campaign } from '../integrations/models/ad-entities.model';
import { attachOpportunityToStep } from '../objectives/attach-opportunity';
import { ObjectiveService, type Actor as ObjectiveActor } from '../objectives/objective.service';
import { AnalyticsService } from '../performance/analytics/analytics.service';
import { ResearchService, type ResearchActor } from '../research/research.service';
import { UserModel } from '../users/user.model';
import { competitorText, googleProposalInputSchema, googleStrategyInputSchema } from './agent';
import { availableContent, googleHistory, linkedContent, pastTerms } from './data';
import { exportFile, type ExportKind } from './export';
import { GoogleCampaignPlanModel, GoogleOpportunityModel, type GoogleCampaignPlan, type GoogleOpportunity, type GoogleProposal } from './models';
import { GoogleOpportunityGenerator } from './opportunities';
import { inspectPage } from './page-check';
import { APPROVAL_STEP, budgetHash, budgetSnapshot, campaignHash, changePlan, ensurePlan, getPlan, scopeHash, writePart, writeStrategy, type GooglePartName } from './plan';
import { recommendGooglePlan } from './recommend';
import { sameCampaignName } from '@mp/shared';
import { aboutLabel } from '@mp/shared';

const P = PERMISSIONS;
const iso = (d: Date | null | undefined) => (d ? new Date(d).toISOString() : null);
const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const newId = (prefix: string) => `${prefix}-${new Types.ObjectId().toString().slice(-12)}`;
export type GoogleActor = ResearchActor;

export const KEYWORD_METRICS_NOTE = 'Search volume, cost per click, competition and trends: not available. No keyword data provider is connected, so none is shown or estimated.';
const IDEA_SOURCE: Record<string, GoogleKeywordSource> = { CONTEXT: 'AI', LANDING_PAGE: 'LANDING_PAGE', COMPETITOR: 'COMPETITOR', INTENT_THEME: 'INTENT_THEME' };

/** Compact copy of an opportunity kept on the objective's step (the full record stays in its own collection). */
function compact(o: GoogleOpportunity) {
  return {
    id: String(o._id), title: o.title, topic: o.topic, themeId: o.themeId, campaignType: o.campaignType, goal: o.goal, intent: o.intent, funnel: o.funnel, country: o.country, city: o.city, university: o.university, runIn: o.runIn ?? [], allListings: o.allListings ?? false, audience: o.audience, segment: o.segment, intake: o.intake,
    suggestion: o.suggestion, rationale: o.rationale, evidence: o.evidence.slice(0, 10), related: o.related.slice(0, 8), hasPerformanceEvidence: o.hasPerformanceEvidence, missing: o.missing.slice(0, 8), limitations: o.limitations, researchSessionIds: o.researchSessionIds, support: o.support, generatedAt: iso(o.generatedAt),
  };
}
type Compact = ReturnType<typeof compact>;
export function opportunityDto(o: GoogleOpportunity) {
  return { ...compact(o), evidence: o.evidence, related: o.related, missing: o.missing, status: o.status, objectiveId: o.objectiveId ? String(o.objectiveId) : null, supportScore: o.supportScore, batchId: o.batchId, target: o.target };
}

/**
 * The Google Ads / SEM objective service. It plans a Search campaign as a LOCAL DRAFT, runs it through the Phase 2 review
 * and a separate budget approval (the shared approval gate), and prepares it for a person to create in Google Ads. It has
 * no code path that creates, changes or launches anything in Google Ads, and no approval here spends money.
 */
export class GoogleCampaignService {
  readonly research: ResearchService;
  readonly objectives: ObjectiveService;
  private readonly analytics: AnalyticsService;
  private readonly generator: GoogleOpportunityGenerator;
  private readonly gate: CampaignApprovalGate<GoogleCampaignPlan>;
  private static listening = false;

  constructor(private readonly ctx: AppContext, private readonly ai: AiModule) {
    this.research = new ResearchService(ctx, ai);
    this.objectives = new ObjectiveService(ctx);
    this.analytics = new AnalyticsService(ctx);
    this.generator = new GoogleOpportunityGenerator(this.research);
    this.gate = new CampaignApprovalGate(ctx, this.objectives, this.adapter());
    if (!GoogleCampaignService.listening) {
      GoogleCampaignService.listening = true;
      this.gate.register();
      ObjectiveService.completionGuards.push(async (e) => {
        if (e.type !== 'GOOGLE_ADS') return;
        await this.guardCompletion(e.objectiveId, e.stepId, e.actor);
      });
    }
  }

  // ── Actors and guards ──────────────────────────────────────────────────

  private aiActor = (a: GoogleActor): AiActor => ({ tenant: a.tenant, viewer: crmViewer(a.tenant, a.userId), userId: a.userId });
  private objActor = (a: GoogleActor): ObjectiveActor => ({ tenant: a.tenant, userId: a.userId });
  private assert(a: GoogleActor, p: (typeof P)[keyof typeof P]) {
    if (!has(a.tenant, p)) throw Errors.forbidden('You do not have permission for this');
  }
  private async googleObjective(a: GoogleActor, id: string): Promise<ObjectiveDto> {
    this.assert(a, OBJECTIVE_TYPE_DEFS.GOOGLE_ADS.permissions.read);
    const o = await this.objectives.get(this.objActor(a), id);
    // Version 1 objectives keep the generic workspace; this API plans on the current workflow only.
    if (o.type !== 'GOOGLE_ADS' || !o.steps.some((s) => s.id === 'grouping')) throw Errors.notFound('Google Ads objective');
    return o;
  }
  private out = (o: ObjectiveDto, step: string) => (o.steps.find((s) => s.id === step)?.output ?? {}) as Record<string, unknown>;
  private async editable(a: GoogleActor, id: string): Promise<ObjectiveDto> {
    const o = await this.googleObjective(a, id);
    this.assert(a, P.CAMPAIGNS_UPDATE);
    if (o.status === 'WAITING_REVIEW') throw Errors.conflict('A review is pending. Decide it or withdraw it before changing the campaign.');
    if (!o.allowed.edit) throw Errors.forbidden('You cannot change this objective right now');
    return o;
  }
  private today = (t: TenantContext) => new Intl.DateTimeFormat('en-CA', { timeZone: t.organization.timezone || 'UTC', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  private async audit(req: Request, resourceId: string | Types.ObjectId, action: (typeof AUDIT_ACTIONS)[keyof typeof AUDIT_ACTIONS], metadata: Record<string, unknown> = {}) {
    await this.ctx.audit.recordFromRequest(req, { action, resourceType: 'GoogleCampaignPlan', resourceId: new Types.ObjectId(String(resourceId)), metadata });
  }

  // ── Opportunities ──────────────────────────────────────────────────────

  async generateOpportunities(req: Request, a: GoogleActor, target: GoogleTargetInput) {
    this.assert(a, P.CAMPAIGNS_UPDATE);
    const docs = await this.generator.generate(a.tenant.organizationId, a.userId, target, { leads: has(a.tenant, P.LEADS_READ), strategies: has(a.tenant, P.AI_READ) }, this.today(a.tenant));
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.GOOGLE_OPPORTUNITIES, resourceType: 'GoogleOpportunity', resourceId: docs[0]?._id ?? new Types.ObjectId(), metadata: { count: docs.length } });
    return { batchId: docs[0]?.batchId ?? null, items: docs.map(opportunityDto) };
  }

  async listOpportunities(a: GoogleActor, q: GoogleOpportunityListQuery) {
    this.assert(a, P.CAMPAIGNS_READ);
    const org = a.tenant.organizationId;
    const batches = await GoogleOpportunityModel.aggregate<{ _id: string; at: Date; n: number }>([{ $match: { organizationId: org } }, { $group: { _id: '$batchId', at: { $max: '$generatedAt' }, n: { $sum: 1 } } }, { $sort: { at: -1 } }, { $limit: 10 }]);
    const batchId = q.batchId ?? batches[0]?._id;
    const filter: Record<string, unknown> = { organizationId: org, ...(batchId && { batchId }) };
    if (q.country) filter.country = { $regex: `^${escapeRegex(q.country)}$`, $options: 'i' };
    if (q.city) filter.city = { $regex: `^${escapeRegex(q.city)}$`, $options: 'i' };
    filter.status = q.status ?? { $ne: 'DISMISSED' };
    if (q.support) filter.support = q.support;
    if (q.intent) filter.intent = q.intent;
    if (q.q) filter.$or = [{ title: { $regex: escapeRegex(q.q), $options: 'i' } }, { topic: { $regex: escapeRegex(q.q), $options: 'i' } }];
    const sort: Record<string, 1 | -1> = q.sort === 'title' ? { title: 1 } : q.sort === 'newest' ? { generatedAt: -1 } : { supportScore: -1, title: 1 };
    const [rows, total] = await Promise.all([GoogleOpportunityModel.find(filter).sort(sort).skip((q.page - 1) * q.limit).limit(q.limit).lean<GoogleOpportunity[]>(), GoogleOpportunityModel.countDocuments(filter)]);
    return { items: rows.map(opportunityDto), meta: { pagination: paginationMeta(q.page, q.limit, total) }, batchId: batchId ?? null, batches: batches.map((b) => ({ id: b._id, generatedAt: iso(b.at)!, count: b.n })) };
  }

  private async opportunity(a: GoogleActor, id: string): Promise<GoogleOpportunity> {
    this.assert(a, P.CAMPAIGNS_READ);
    const o = await GoogleOpportunityModel.findOne({ _id: id, organizationId: a.tenant.organizationId }).lean<GoogleOpportunity>();
    if (!o) throw Errors.notFound('Opportunity');
    return o;
  }

  async setOpportunityStatus(a: GoogleActor, id: string, status: GoogleOpportunity['status']) {
    const o = await this.opportunity(a, id);
    this.assert(a, P.CAMPAIGNS_UPDATE);
    const u = await GoogleOpportunityModel.findOneAndUpdate({ _id: o._id, organizationId: a.tenant.organizationId }, { $set: { status } }, { returnDocument: 'after' }).lean<GoogleOpportunity>();
    return opportunityDto(u!);
  }

  /** Attaching works on any version of a Google Ads objective; everything else here plans on the current workflow only. */
  async attachOpportunity(req: Request, a: GoogleActor, opportunityId: string, objectiveId: string) {
    const o = await this.opportunity(a, opportunityId);
    this.assert(a, OBJECTIVE_TYPE_DEFS.GOOGLE_ADS.permissions.read);
    const target = await this.objectives.get(this.objActor(a), objectiveId);
    if (target.type !== 'GOOGLE_ADS') throw Errors.notFound('Google Ads objective');
    this.assert(a, P.CAMPAIGNS_UPDATE);
    if (target.status === 'WAITING_REVIEW') throw Errors.conflict('A review is pending. Decide it or withdraw it before changing the campaign.');
    if (!target.allowed.edit) throw Errors.forbidden('You cannot change this objective right now');
    const picked = { opportunity: compact(o), opportunityId: String(o._id), selectedAt: new Date().toISOString() };
    const dto = await attachOpportunityToStep(this.objectives, req, this.objActor(a), target, { target: o.target, output: picked, label: `Search opportunity: ${o.title}`, note: `${o.suggestion} ${o.rationale}` });
    await GoogleOpportunityModel.updateOne({ _id: o._id, organizationId: a.tenant.organizationId }, { $set: { status: 'SAVED', objectiveId: new Types.ObjectId(objectiveId) } });
    return dto;
  }

  async createObjectiveFromOpportunity(req: Request, a: GoogleActor, opportunityId: string) {
    const o = await this.opportunity(a, opportunityId);
    this.assert(a, P.CAMPAIGNS_UPDATE);
    const created = await this.objectives.create(req, this.objActor(a), { type: 'GOOGLE_ADS', title: o.title.slice(0, 160), description: o.suggestion.slice(0, 400) });
    return this.attachOpportunity(req, a, opportunityId, created.id);
  }

  // ── Objective list ─────────────────────────────────────────────────────

  /** Both approval states and launch preparation for several objectives. Ids of other organizations are ignored. */
  async statuses(a: GoogleActor, ids: string[]) {
    this.assert(a, P.CAMPAIGNS_READ);
    const org = a.tenant.organizationId;
    const plans = await GoogleCampaignPlanModel.find({ organizationId: org, objectiveId: { $in: ids.map((x) => new Types.ObjectId(x)) } }).lean<GoogleCampaignPlan[]>();
    const items = await Promise.all(
      plans.map(async (plan) => {
        const objectiveId = String(plan.objectiveId);
        const { campaign, budget } = await this.gate.states(org, plan, objectiveId);
        const r = campaign.status === 'APPROVED' && budget.status === 'APPROVED' ? await this.readiness(a.tenant, objectiveId, plan) : null;
        const launch: 'NOT_READY' | 'READY' | 'PREPARED' = r?.ready ? (r.preparation?.current ? 'PREPARED' : 'READY') : 'NOT_READY';
        return { objectiveId, campaign: campaign.status, budget: budget.status, launch };
      }),
    );
    return { items };
  }

  // ── Research ───────────────────────────────────────────────────────────

  async startResearch(req: Request, a: GoogleActor, objectiveId: string) {
    const o = await this.editable(a, objectiveId);
    const opp = this.out(o, 'opportunity').opportunity as Compact | undefined;
    if (!opp) throw Errors.conflict('Select an opportunity first.');
    const availability = await this.research.availability(a);
    const place = aboutLabel(opp);
    const kind: ResearchKind = opp.university ? 'UNIVERSITY_MARKET' : opp.city ? 'CITY' : 'COUNTRY';
    const where = { country: opp.country ?? undefined, city: opp.city ?? undefined };
    const phrase = `student accommodation ${opp.allListings ? 'abroad' : place}`.trim();
    const wanted: Array<{ type: ResearchKind; title: string; context: Record<string, unknown> }> = [
      // Research on one place needs a place; an idea about all listings has none.
      ...(opp.allListings ? [] : [{ type: kind, title: `${RESEARCH_TYPE_DEFS[kind].label}: ${place}`, context: { ...where, university: opp.university ?? undefined, topic: opp.topic } }]),
      { type: 'KEYWORD', title: `Search phrasing: ${place}`, context: { topic: phrase, ...where } },
      { type: 'SEARCH_INTENT', title: `Search intent: ${place}`, context: { topic: phrase, ...where } },
      { type: 'COMPETITOR', title: `Competitor positioning and offers: ${place}`, context: { topic: phrase, ...where } },
    ];
    if (opp.intake && (opp.country || opp.university)) wanted.push({ type: 'INTAKE', title: `Intake: ${opp.university ?? opp.country}`, context: { country: opp.country ?? undefined, university: opp.university ?? undefined } });
    const existing = await this.research.list(a, { objectiveId, stepId: 'research', page: 1, limit: 50 } as never).catch(() => ({ items: [] as Array<{ title: string }> }));
    const have = new Set(existing.items.map((s) => s.title));
    const started: Array<{ id: string; title: string; type: ResearchKind }> = [];
    const skipped: Array<{ type: ResearchKind | 'KEYWORD_METRICS'; reason: string }> = [{ type: 'KEYWORD_METRICS', reason: KEYWORD_METRICS_NOTE }];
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
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.GOOGLE_RESEARCH, resourceType: 'ObjectiveInstance', resourceId: new Types.ObjectId(objectiveId), metadata: { started: started.length, skipped: skipped.length } });
    return { started, skipped };
  }

  // ── Strategy ───────────────────────────────────────────────────────────

  private async aiAvailable(a: GoogleActor, kind: 'GOOGLE_STRATEGY' | 'GOOGLE_PROPOSAL') {
    const availability = await this.ai.orchestrator.availability(a.tenant.organizationId, 'content', kind);
    if (!availability.ok) throw new AppError(409, 'CONFLICT', availability.reason ?? 'No AI provider is available.');
  }

  async generateStrategy(req: Request, a: GoogleActor, objectiveId: string, section?: (typeof GOOGLE_STRATEGY_SECTIONS)[number]) {
    const o = await this.editable(a, objectiveId);
    if (!this.out(o, 'opportunity').opportunity) throw Errors.conflict('Select an opportunity first.');
    const plan = await getPlan(a.tenant.organizationId, objectiveId);
    if (section && !plan?.strategy) throw Errors.conflict('Create the strategy first; sections can be regenerated after that.');
    if ((this.out(o, 'strategy').strategyMeta as { status?: string } | undefined)?.status === 'PENDING') throw Errors.conflict('A strategy is already being generated.');
    await this.aiAvailable(a, 'GOOGLE_STRATEGY');
    // The pending marker goes in before the job starts, so the job's result can never be overwritten by it.
    await this.objectives.saveStep(req, this.objActor(a), objectiveId, 'strategy', { output: { ...this.out(o, 'strategy'), strategyMeta: { status: 'PENDING', taskId: null, at: new Date().toISOString(), section: section ?? null } }, material: false });
    let task;
    try {
      task = await this.ai.orchestrator.submit(req, this.aiActor(a), 'GOOGLE_STRATEGY', googleStrategyInputSchema.parse({ objectiveId, ...(section && { section }), requestId: new Types.ObjectId().toString() }));
    } catch (e) {
      await this.objectives.recordStepOutput(null, this.objActor(a), objectiveId, 'strategy', { strategyMeta: { status: 'FAILED', error: 'The request could not be started.' } }).catch(() => undefined);
      throw e;
    }
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.GOOGLE_AI, resourceType: 'ObjectiveInstance', resourceId: new Types.ObjectId(objectiveId), metadata: { kind: 'strategy', taskId: String(task._id), section: section ?? null } });
    return { taskId: String(task._id) };
  }

  async strategyStatus(a: GoogleActor, objectiveId: string) {
    const o = await this.googleObjective(a, objectiveId);
    const meta = (this.out(o, 'strategy').strategyMeta ?? null) as { status?: string; taskId?: string | null; error?: string; at?: string } | null;
    if (meta?.status !== 'PENDING') return { meta };
    // The pending marker has no task id yet; find the newest strategy task of this objective.
    const task = await AiTaskModel.findOne({ organizationId: a.tenant.organizationId, kind: 'GOOGLE_STRATEGY', 'input.objectiveId': objectiveId, ...(meta.at && { createdAt: { $gte: new Date(meta.at) } }) }, { status: 1, error: 1 }).sort({ createdAt: -1 }).lean<{ status: string; error?: { message?: string } | null }>();
    if (task && (task.status === 'FAILED' || task.status === 'CANCELLED')) {
      const next = { ...meta, status: 'FAILED', error: task.status === 'CANCELLED' ? 'The strategy was cancelled.' : (task.error?.message ?? 'The strategy could not be generated.') };
      if (o.allowed.edit) await this.objectives.recordStepOutput(null, this.objActor(a), objectiveId, 'strategy', { strategyMeta: next }).catch(() => undefined);
      return { meta: next };
    }
    return { meta };
  }

  async saveStrategy(req: Request, a: GoogleActor, objectiveId: string, strategy: GoogleStrategyInput, version: number) {
    await this.editable(a, objectiveId);
    const plan = await getPlan(a.tenant.organizationId, objectiveId);
    const source = plan?.strategy?.source === 'ai' || plan?.strategy?.source === 'ai-edited' ? 'ai-edited' : 'manual';
    await writeStrategy(this.objectives, req, this.objActor(a), objectiveId, strategy, { reason: plan?.strategy ? 'Edited by a person' : 'Written by hand', source, evidence: plan?.strategy?.evidence ?? [], expectedVersion: version });
    await this.audit(req, objectiveId, AUDIT_ACTIONS.GOOGLE_PLAN, { part: 'strategy' });
    return this.workspace(a, objectiveId);
  }

  /** Links research sessions of this objective to the strategy as its evidence. */
  async attachEvidence(req: Request, a: GoogleActor, objectiveId: string, sessionIds: string[]) {
    await this.editable(a, objectiveId);
    const plan = await getPlan(a.tenant.organizationId, objectiveId);
    if (!plan?.strategy) throw Errors.conflict('Create the strategy first.');
    const linked = await this.research.list(a, { objectiveId, page: 1, limit: 50 } as never).catch(() => ({ items: [] as Array<{ id: string; title: string }> }));
    const chosen = sessionIds.map((id) => linked.items.find((s) => s.id === id));
    if (chosen.some((s) => !s)) throw Errors.badRequest('Only research linked to this objective can be attached.');
    const kept = (plan.strategy.evidence as Array<{ kind: string }>).filter((e) => e.kind !== 'session');
    const evidence = [...kept, ...chosen.map((s) => ({ kind: 'session', sessionId: s!.id, refId: s!.id, label: s!.title, url: null }))];
    await writeStrategy(this.objectives, req, this.objActor(a), objectiveId, plan.strategy.value, { reason: 'Attached research', source: plan.strategy.source, evidence });
    await this.audit(req, objectiveId, AUDIT_ACTIONS.GOOGLE_PLAN, { part: 'evidence', sessions: sessionIds.length });
    return this.workspace(a, objectiveId);
  }

  // ── Parts of the plan ──────────────────────────────────────────────────

  private async save<T>(req: Request, a: GoogleActor, objectiveId: string, part: GooglePartName, value: T, version: number, reason: string, metadata: Record<string, unknown>) {
    await writePart(this.objectives, req, this.objActor(a), objectiveId, part, value, { reason, expectedVersion: version });
    await this.audit(req, objectiveId, AUDIT_ACTIONS.GOOGLE_PLAN, { part, ...metadata });
    return this.workspace(a, objectiveId);
  }

  async saveKeywords(req: Request, a: GoogleActor, objectiveId: string, keywords: GoogleKeyword[], version: number) {
    await this.editable(a, objectiveId);
    return this.save(req, a, objectiveId, 'keywords', keywords, version, 'Edited by a person', { count: keywords.length });
  }

  /**
   * Imports keywords from CSV text. Only the words and their planning fields are read: volume, cost or competition columns
   * are ignored and reported, because this product cannot verify them.
   */
  async importKeywords(req: Request, a: GoogleActor, objectiveId: string, csv: string, version: number) {
    await this.editable(a, objectiveId);
    const rows = parseCsv(csv, GOOGLE_LIMITS.importRows);
    if (rows.length < 1) throw Errors.badRequest('The file is empty.');
    if (rows.length > GOOGLE_LIMITS.importRows) throw Errors.badRequest(`Import at most ${GOOGLE_LIMITS.importRows} rows at a time.`);
    const header = rows[0]!.map((h) => h.trim().toLowerCase());
    const col = (...names: string[]) => header.findIndex((h) => names.includes(h));
    const kw = col('keyword', 'keywords', 'keyword text', 'search term');
    const body = kw >= 0 ? rows.slice(1) : rows;
    const at = { text: kw >= 0 ? kw : 0, match: col('match type', 'match'), intent: col('intent', 'search intent'), topic: col('topic', 'theme'), url: col('final url', 'destination', 'destination page', 'url'), notes: col('notes', 'note') };
    const known = [at.text, at.match, at.intent, at.topic, at.url, at.notes];
    const ignored = kw >= 0 ? rows[0]!.filter((_, i) => !known.includes(i)).map((h) => h.trim().slice(0, 60)).filter(Boolean) : [];
    const plan = await getPlan(a.tenant.organizationId, objectiveId);
    const current = plan?.keywords?.value ?? [];
    const seen = new Set(current.map((k) => normalizeKeyword(k.text)));
    const added: GoogleKeyword[] = [];
    const rejected: Array<{ line: number; text: string; reason: string }> = [];
    body.forEach((r, i) => {
      const cell = (n: number) => (n >= 0 ? (r[n] ?? '').trim() : '');
      // Quotes and brackets are how files write match types.
      const raw = cell(at.text);
      const exact = /^\[.*\]$/.test(raw);
      const phrase = /^".*"$/.test(raw);
      const text = raw.replace(/^[["]|[\]"]$/g, '').trim();
      const problem = keywordProblem(text) ?? (seen.has(normalizeKeyword(text)) ? 'Already planned.' : null) ?? (current.length + added.length >= GOOGLE_LIMITS.keywords ? `A plan holds at most ${GOOGLE_LIMITS.keywords} keywords.` : null);
      if (problem) {
        rejected.push({ line: i + (kw >= 0 ? 2 : 1), text: text.slice(0, 80), reason: problem });
        return;
      }
      seen.add(normalizeKeyword(text));
      const m = cell(at.match).toUpperCase();
      const intent = cell(at.intent).toUpperCase();
      const url = cell(at.url);
      added.push({
        id: newId('kw'), text, matchType: m.includes('EXACT') || exact ? 'EXACT' : m.includes('BROAD') ? 'BROAD' : m.includes('PHRASE') || phrase ? 'PHRASE' : 'PHRASE',
        intent: (['INFORMATIONAL', 'NAVIGATIONAL', 'COMMERCIAL', 'TRANSACTIONAL'] as const).find((x) => intent.startsWith(x)) ?? 'COMMERCIAL', funnel: 'CONSIDERATION', topic: cell(at.topic).slice(0, 120), market: '', language: '', destinationUrl: /^https?:\/\/[^\s@]+$/i.test(url) ? url.slice(0, 1000) : '', notes: cell(at.notes).slice(0, 500), evidence: '', source: 'IMPORT',
      });
    });
    if (!added.length) throw Errors.badRequest(`No keyword could be imported. ${rejected.slice(0, 3).map((x) => `Line ${x.line}: ${x.reason}`).join(' ')}`);
    await writePart(this.objectives, req, this.objActor(a), objectiveId, 'keywords', [...current, ...added], { reason: `Imported ${added.length} keyword(s)`, expectedVersion: version });
    await this.audit(req, objectiveId, AUDIT_ACTIONS.GOOGLE_PLAN, { part: 'keywords', imported: added.length, rejected: rejected.length });
    return { workspace: await this.workspace(a, objectiveId), imported: added.length, rejected: rejected.slice(0, 20), ignoredColumns: ignored.slice(0, 20) };
  }

  async saveGrouping(req: Request, a: GoogleActor, objectiveId: string, grouping: GoogleGrouping, version: number) {
    await this.editable(a, objectiveId);
    const plan = await getPlan(a.tenant.organizationId, objectiveId);
    const ids = new Set((plan?.keywords?.value ?? []).map((k) => k.id));
    if (grouping.groups.some((g) => g.keywordIds.some((id) => !ids.has(id)))) throw Errors.badRequest('An ad group refers to a keyword that is not in the keyword research. Reload and try again.');
    return this.save(req, a, objectiveId, 'grouping', grouping, version, 'Edited by a person', { groups: grouping.groups.length, negatives: grouping.negatives.length });
  }

  async saveAudience(req: Request, a: GoogleActor, objectiveId: string, audience: GoogleAudience, version: number) {
    await this.editable(a, objectiveId);
    // Sensitive characteristics are refused outright; other policy rules are checks on the draft.
    const bad = [...audience.segments.flatMap((s) => [s.label, s.note]), audience.retargeting, audience.notes].find((t) => SENSITIVE_TARGETING.test(t));
    if (bad) throw Errors.badRequest(`Targeting must not refer to sensitive personal characteristics (“${bad.slice(0, 80)}”).`);
    return this.save(req, a, objectiveId, 'audience', audience, version, 'Edited by a person', { locations: audience.locations.length });
  }

  async saveBudget(req: Request, a: GoogleActor, objectiveId: string, budget: GoogleBudget, version: number) {
    await this.editable(a, objectiveId);
    if ((durationDays(budget.startDate, budget.endDate) ?? 0) > GOOGLE_LIMITS.maxDurationDays) throw Errors.badRequest(`A campaign plan covers at most ${GOOGLE_LIMITS.maxDurationDays} days.`);
    return this.save(req, a, objectiveId, 'budget', budget, version, 'Edited by a person', { amount: budget.amount, currency: budget.currency, type: budget.budgetType });
  }

  async saveLanding(req: Request, a: GoogleActor, objectiveId: string, pages: GoogleLandingPage[], version: number) {
    await this.editable(a, objectiveId);
    if ((await linkedContent(a.tenant.organizationId, pages)).missing.length) throw Errors.badRequest('A linked content record was not found.');
    return this.save(req, a, objectiveId, 'landing', pages, version, 'Edited by a person', { pages: pages.length });
  }

  /** Requests a planned page once and stores what was seen. Only pages saved in the plan can be requested. */
  async checkPage(req: Request, a: GoogleActor, objectiveId: string, url: string) {
    await this.editable(a, objectiveId);
    const org = a.tenant.organizationId;
    const plan = await getPlan(org, objectiveId);
    if (!plan?.landing?.value.some((p) => p.url === url)) throw Errors.badRequest('Save the page in the landing page plan before checking it.');
    const result = await inspectPage(url, { ...this.ctx.pageCheck, requireHttps: this.ctx.config.isProduction });
    await changePlan(org, objectiveId, a.userId, (p) => ({ pageChecks: [...p.pageChecks.filter((x) => x.url !== url), result].slice(-30) }));
    await this.audit(req, objectiveId, AUDIT_ACTIONS.GOOGLE_PAGE_CHECK, { ok: result.ok, status: result.status });
    return this.workspace(a, objectiveId);
  }

  async saveAds(req: Request, a: GoogleActor, objectiveId: string, ads: GoogleAd[], version: number) {
    await this.editable(a, objectiveId);
    const plan = await getPlan(a.tenant.organizationId, objectiveId);
    const groups = new Set((plan?.grouping?.value.groups ?? []).map((g) => g.key));
    if (ads.some((x) => x.groupKey && !groups.has(x.groupKey))) throw Errors.badRequest('An ad refers to an ad group that does not exist.');
    return this.save(req, a, objectiveId, 'ads', ads, version, 'Edited by a person', { ads: ads.length });
  }

  async saveConfiguration(req: Request, a: GoogleActor, objectiveId: string, configuration: GoogleConfiguration, version: number) {
    await this.editable(a, objectiveId);
    const plan = await getPlan(a.tenant.organizationId, objectiveId);
    const groups = new Set((plan?.grouping?.value.groups ?? []).map((g) => g.key));
    if (configuration.adGroups.some((x) => !groups.has(x.groupKey))) throw Errors.badRequest('The draft refers to an ad group that does not exist.');
    return this.save(req, a, objectiveId, 'configuration', configuration, version, 'Edited by a person', { adGroups: configuration.adGroups.length, bidding: configuration.campaign.bidding.strategy });
  }

  async restore(req: Request, a: GoogleActor, objectiveId: string, part: GooglePartName, versionNumber: number) {
    await this.editable(a, objectiveId);
    const plan = await getPlan(a.tenant.organizationId, objectiveId);
    const current = plan?.[part];
    const v = current?.versions.find((x) => x.number === versionNumber);
    if (!current || !v) throw Errors.notFound('Version');
    const reason = `Restored version ${versionNumber}`;
    if (part === 'strategy') await writeStrategy(this.objectives, req, this.objActor(a), objectiveId, v.value as never, { reason, source: 'restored', evidence: plan!.strategy!.evidence });
    else await writePart(this.objectives, req, this.objActor(a), objectiveId, part, v.value, { reason });
    await this.audit(req, objectiveId, AUDIT_ACTIONS.GOOGLE_PLAN, { part, restored: versionNumber });
    return this.workspace(a, objectiveId);
  }

  async content(a: GoogleActor, objectiveId: string) {
    await this.googleObjective(a, objectiveId);
    this.assert(a, P.CONTENT_READ);
    const base = await this.research.registry.insight.baseUrl(a.tenant.organizationId);
    return { ...(await availableContent(a.tenant.organizationId)), websiteUrl: base };
  }

  /** A prepared proposal for each planning step, from the saved plan and recorded data. Saves nothing. */
  async recommendations(a: GoogleActor, objectiveId: string) {
    const o = await this.googleObjective(a, objectiveId);
    const org = a.tenant.organizationId;
    const today = this.today(a.tenant);
    const plan = await getPlan(org, objectiveId);
    const { accounts } = await this.checks(a.tenant, objectiveId, plan);
    return recommendGooglePlan({ org, today, title: o.title, opportunity: (this.out(o, 'opportunity').opportunity as Record<string, unknown> | undefined) ?? null, plan, accountCurrency: accounts.find((x) => x.currency)?.currency ?? null });
  }

  /** Past keywords and search terms of the account, labelled as past performance. */
  async accountTerms(a: GoogleActor, objectiveId: string) {
    await this.googleObjective(a, objectiveId);
    const org = a.tenant.organizationId;
    const today = this.today(a.tenant);
    const [keywords, searchTerms] = await Promise.all([pastTerms(org, 'KEYWORD', today), pastTerms(org, 'SEARCH_TERM', today)]);
    return { keywords, searchTerms, note: 'Past performance of your own account over the last 90 days. It is not search volume, current cost per click or competition.', source: keywords.length || searchTerms.length ? 'Synchronized from the connected Google Ads account.' : 'No Google Ads keywords or search terms are synchronized.' };
  }

  // ── Proposals ──────────────────────────────────────────────────────────

  private async startProposal(req: Request, a: GoogleActor, objectiveId: string, kind: GoogleProposalKind, source: string) {
    const org = a.tenant.organizationId;
    this.assert(a, P.AI_USE);
    await this.aiAvailable(a, 'GOOGLE_PROPOSAL');
    const plan = await ensurePlan(org, objectiveId, a.userId);
    if (plan.proposals.some((p) => p.status === 'PENDING' && p.kind === kind && p.source === source)) throw Errors.conflict('That is already being prepared.');
    const proposal: GoogleProposal = { id: newId('p'), kind, source, status: 'PENDING', items: [], notes: [], error: null, taskId: null, createdAt: new Date().toISOString(), createdBy: String(a.userId) };
    await changePlan(org, objectiveId, a.userId, (p) => ({ proposals: [...p.proposals, proposal].slice(-GOOGLE_LIMITS.proposals) }));
    try {
      const task = await this.ai.orchestrator.submit(req, this.aiActor(a), 'GOOGLE_PROPOSAL', googleProposalInputSchema.parse({ objectiveId, proposalId: proposal.id }));
      await changePlan(org, objectiveId, a.userId, (p) => ({ proposals: p.proposals.map((x) => (x.id === proposal.id ? { ...x, taskId: String(task._id) } : x)) }));
    } catch (e) {
      await changePlan(org, objectiveId, a.userId, (p) => ({ proposals: p.proposals.filter((x) => x.id !== proposal.id) }));
      throw e;
    }
    await this.audit(req, objectiveId, AUDIT_ACTIONS.GOOGLE_AI, { kind, source });
    return { proposalId: proposal.id };
  }

  async keywordIdeas(req: Request, a: GoogleActor, objectiveId: string, source: GoogleIdeaSource) {
    const o = await this.editable(a, objectiveId);
    const opp = this.out(o, 'opportunity').opportunity as Compact | undefined;
    if (!opp) throw Errors.conflict('Select an opportunity first.');
    const org = a.tenant.organizationId;
    const plan = await ensurePlan(org, objectiveId, a.userId);
    if (source === 'INTENT_THEME') {
      const have = new Set((plan.keywords?.value ?? []).map((k) => normalizeKeyword(k.text)));
      const items = intentThemeKeywords(opp).filter((k) => !have.has(k.text)).map((k) => ({ ...k, reason: `Template: ${k.intent.toLowerCase()} search about this place.` }));
      const proposal: GoogleProposal = { id: newId('p'), kind: 'keywords', source, status: 'READY', items: items.slice(0, GOOGLE_LIMITS.proposalItems), notes: ['Made from fixed templates, not from search data. No volume or cost is known.'], error: null, taskId: null, createdAt: new Date().toISOString(), createdBy: String(a.userId) };
      await changePlan(org, objectiveId, a.userId, (p) => ({ proposals: [...p.proposals, proposal].slice(-GOOGLE_LIMITS.proposals) }));
      return { proposalId: proposal.id };
    }
    if (source === 'LANDING_PAGE' && !plan.pageChecks.some((p) => p.ok)) throw Errors.conflict('Check a landing page first. Ideas come only from pages that were actually read.');
    if (source === 'COMPETITOR' && !(await competitorText(org))) throw Errors.conflict('No competitor website scan is stored, so there is nothing to draw ideas from.');
    if (!(source in GOOGLE_IDEA_SOURCES)) throw Errors.badRequest('Unknown idea source.');
    return this.startProposal(req, a, objectiveId, 'keywords', source);
  }

  async negativeIdeas(req: Request, a: GoogleActor, objectiveId: string) {
    await this.editable(a, objectiveId);
    const plan = await getPlan(a.tenant.organizationId, objectiveId);
    if (!plan?.keywords?.value.length) throw Errors.conflict('Add keywords first.');
    return this.startProposal(req, a, objectiveId, 'negatives', 'CONTEXT');
  }

  async adIdeas(req: Request, a: GoogleActor, objectiveId: string, adKey: string) {
    await this.editable(a, objectiveId);
    const plan = await getPlan(a.tenant.organizationId, objectiveId);
    if (!plan?.ads?.value.some((x) => x.key === adKey)) throw Errors.conflict('Save the ad before asking for ideas.');
    return this.startProposal(req, a, objectiveId, 'ad', adKey);
  }

  /** The proposals, with jobs that failed marked as such. */
  async proposals(a: GoogleActor, objectiveId: string) {
    const o = await this.googleObjective(a, objectiveId);
    const org = a.tenant.organizationId;
    let plan = await getPlan(org, objectiveId);
    const waiting = plan?.proposals.filter((p) => p.status === 'PENDING' && p.taskId) ?? [];
    if (waiting.length && o.allowed.edit) {
      const tasks = await AiTaskModel.find({ organizationId: org, _id: { $in: waiting.map((p) => p.taskId) }, status: { $in: ['FAILED', 'CANCELLED'] } }, { error: 1 }).lean<Array<{ _id: Types.ObjectId; error?: { message?: string } | null }>>();
      if (tasks.length) {
        plan = await changePlan(org, objectiveId, a.userId, (p) => ({
          proposals: p.proposals.map((x) => {
            const t = tasks.find((y) => String(y._id) === x.taskId);
            return t && x.status === 'PENDING' ? { ...x, status: 'FAILED' as const, error: t.error?.message ?? 'The suggestions could not be prepared.' } : x;
          }),
        }));
      }
    }
    return { items: [...(plan?.proposals ?? [])].reverse() };
  }

  /** Applying is the explicit confirmation: only the chosen items are added, as a new version of that part. */
  async decideProposal(req: Request, a: GoogleActor, objectiveId: string, proposalId: string, input: GoogleProposalDecision) {
    await this.editable(a, objectiveId);
    const org = a.tenant.organizationId;
    const plan = await getPlan(org, objectiveId);
    const proposal = plan?.proposals.find((p) => p.id === proposalId);
    if (!plan || !proposal) throw Errors.notFound('Proposal');
    if (proposal.status !== 'READY') throw Errors.conflict('This proposal is not waiting for a decision.');
    const finish = (status: 'APPLIED' | 'REJECTED') => changePlan(org, objectiveId, a.userId, (p) => ({ proposals: p.proposals.map((x) => (x.id === proposalId ? { ...x, status } : x)) }));
    if (input.decision === 'REJECT') {
      await finish('REJECTED');
      return this.workspace(a, objectiveId);
    }
    const chosen = [...new Set(input.items)].map((i) => proposal.items[i]);
    if (chosen.some((x) => !x)) throw Errors.badRequest('A chosen suggestion does not exist.');
    const items = chosen as Array<Record<string, string>>;
    if (proposal.kind === 'keywords') {
      const current = plan.keywords?.value ?? [];
      const have = new Set(current.map((k) => normalizeKeyword(k.text)));
      const added: GoogleKeyword[] = items.filter((x) => !have.has(normalizeKeyword(x.text!))).map((x) => ({ id: newId('kw'), text: x.text!, intent: x.intent as GoogleKeyword['intent'], funnel: x.funnel as GoogleKeyword['funnel'], matchType: x.matchType as GoogleKeyword['matchType'], topic: x.topic ?? '', market: plan.strategy?.value.market ?? '', language: '', destinationUrl: '', notes: '', evidence: (x.reason ?? '').slice(0, 300), source: IDEA_SOURCE[proposal.source] ?? 'AI' }));
      if (current.length + added.length > GOOGLE_LIMITS.keywords) throw Errors.conflict(`A plan holds at most ${GOOGLE_LIMITS.keywords} keywords.`);
      await writePart(this.objectives, req, this.objActor(a), objectiveId, 'keywords', [...current, ...added], { reason: `Applied ${added.length} suggested keyword(s)`, expectedVersion: input.version });
    } else if (proposal.kind === 'negatives') {
      const current: GoogleGrouping = plan.grouping?.value ?? { groups: [], negatives: [] };
      const added = items.map((x) => ({ id: newId('neg'), text: x.text!, matchType: x.matchType as GoogleKeyword['matchType'], level: 'CAMPAIGN' as const, groupKey: '', reason: (x.reason ?? '').slice(0, 300), source: 'AI' as const }));
      if (current.negatives.length + added.length > GOOGLE_LIMITS.negatives) throw Errors.conflict(`A plan holds at most ${GOOGLE_LIMITS.negatives} negative keywords.`);
      await writePart(this.objectives, req, this.objActor(a), objectiveId, 'grouping', { ...current, negatives: [...current.negatives, ...added] }, { reason: `Applied ${added.length} suggested negative(s)`, expectedVersion: input.version });
    } else {
      const ads = plan.ads?.value ?? [];
      const ad = ads.find((x) => x.key === proposal.source);
      if (!ad) throw Errors.conflict('The ad no longer exists.');
      const merge = (current: GoogleAd['headlines'], field: string, max: number) => {
        const next = [...current.filter((x) => x.text.trim()), ...items.filter((x) => x.field === field).map((x) => ({ text: x.text!, pin: null }))];
        if (next.length > max) throw Errors.conflict(`An ad holds at most ${max} ${field}s. Remove some first, or apply fewer.`);
        return next;
      };
      const updated = { ...ad, headlines: merge(ad.headlines, 'headline', GOOGLE_LIMITS.headlinesMax), descriptions: merge(ad.descriptions, 'description', GOOGLE_LIMITS.descriptionsMax) };
      await writePart(this.objectives, req, this.objActor(a), objectiveId, 'ads', ads.map((x) => (x.key === ad.key ? updated : x)), { reason: `Applied suggestions to ${ad.name || ad.key}`, expectedVersion: input.version });
    }
    await finish('APPLIED');
    await this.audit(req, objectiveId, AUDIT_ACTIONS.GOOGLE_PLAN, { part: proposal.kind, applied: items.length });
    return this.workspace(a, objectiveId);
  }

  // ── Checks and the workspace ───────────────────────────────────────────

  private async accounts(org: Types.ObjectId) {
    const rows = await AdAccountModel.find({ organizationId: org, provider: 'GOOGLE_ADS', archivedAt: null }, { name: 1, currency: 1, selected: 1, performanceSync: 1, testAccount: 1 }).limit(20).lean<AdAccount[]>();
    return rows.map((r) => ({ id: String(r._id), name: r.name, currency: r.currency, selected: r.selected, testAccount: r.testAccount, lastPerformanceSyncAt: iso(r.performanceSync?.lastSuccessfulAt ?? null) }));
  }

  private async checks(tenant: TenantContext, objectiveId: string, plan: GoogleCampaignPlan | null) {
    const org = tenant.organizationId;
    const [settings, pack, accounts, linked] = await Promise.all([new ContentContextBuilder(this.ctx).settings(org).catch(() => null), buildEvidencePack(org, objectiveId, 'GOOGLE_ADS'), this.accounts(org), linkedContent(org, plan?.landing?.value ?? [])]);
    const evidenceText = [JSON.stringify(plan?.strategy?.value ?? {}), JSON.stringify(pack?.opportunity ?? {}), ...(pack?.sources.map((s) => `${s.title} ${s.excerpt ?? ''}`) ?? []), ...(pack?.findings.map((f) => f.text) ?? []), ...(pack?.intake.map((i) => i.window) ?? []), ...(plan?.pageChecks.map((p) => p.excerpt) ?? [])].join(' ');
    const checks: GoogleCheck[] = googleChecks(
      { strategy: plan?.strategy?.value ?? null, keywords: plan?.keywords?.value ?? [], grouping: plan?.grouping?.value ?? null, audience: plan?.audience?.value ?? null, budget: plan?.budget?.value ?? null, landing: plan?.landing?.value ?? [], ads: plan?.ads?.value ?? [], configuration: plan?.configuration?.value ?? null },
      { today: this.today(tenant), pageChecks: plan?.pageChecks ?? [], bannedPhrases: settings?.bannedPhrases ?? [], evidenceText, assetProblems: linked.problems },
    );
    const currency = plan?.budget?.value.currency;
    const known = [...new Set(accounts.map((x) => x.currency).filter(Boolean))];
    if (currency && known.length) checks.push({ id: 'account-currency', area: 'BUDGET', label: 'The budget currency matches a connected ad account', ok: known.includes(currency), severity: 'WARNING', detail: known.includes(currency) ? currency : `Connected Google Ads account currency: ${known.join(', ')}. The budget is in ${currency}.` });
    return { checks, summary: summarizeChecks(checks), accounts, contentProblems: linked.problems };
  }

  /** Everything the planning screens need, computed from the server's records. */
  async workspace(a: GoogleActor, objectiveId: string) {
    const o = await this.googleObjective(a, objectiveId);
    const org = a.tenant.organizationId;
    const plan = await getPlan(org, objectiveId);
    const [{ checks, summary, accounts, contentProblems }, approvals, history] = await Promise.all([this.checks(a.tenant, objectiveId, plan), this.gate.states(org, plan, objectiveId), googleHistory(org, this.today(a.tenant))]);
    const b = plan?.budget?.value ?? null;
    const totalMinor = b ? totalPlannedMinor(b) : null;
    const matching = history.find((h) => h.currency === b?.currency) ?? history[0] ?? null;
    const part = <T extends { version: number; value: unknown; updatedAt: string; versions: Array<{ number: number; at: string; reason: string }> }>(p: T | null | undefined) => (p ? { version: p.version, value: p.value as T['value'], updatedAt: p.updatedAt, versions: p.versions.map((v) => ({ number: v.number, at: v.at, reason: v.reason })).reverse() } : null);
    const research = await this.research.list(a, { objectiveId, page: 1, limit: 30 } as never).catch(() => ({ items: [] as Array<{ id: string; title: string; status: string }> }));
    return {
      editable: o.allowed.edit && has(a.tenant, P.CAMPAIGNS_UPDATE) && o.status !== 'WAITING_REVIEW',
      locked: o.status === 'WAITING_REVIEW',
      canApproveBudget: has(a.tenant, P.CAMPAIGNS_BUDGET_UPDATE),
      canUseAi: has(a.tenant, P.AI_USE),
      userId: String(a.userId),
      strategy: plan?.strategy ? { ...part(plan.strategy)!, source: plan.strategy.source, evidence: plan.strategy.evidence } : null,
      strategyMeta: (this.out(o, 'strategy').strategyMeta ?? null) as Record<string, unknown> | null,
      keywords: part(plan?.keywords),
      grouping: part(plan?.grouping),
      audience: part(plan?.audience),
      budget: part(plan?.budget),
      landing: part(plan?.landing),
      ads: part(plan?.ads),
      configuration: part(plan?.configuration),
      pageChecks: (plan?.pageChecks ?? []).map(({ excerpt: _excerpt, ...p }) => p),
      conflicts: negativeConflicts(plan?.keywords?.value ?? [], plan?.grouping?.value ?? null),
      keywordMetricsNote: KEYWORD_METRICS_NOTE,
      budgetSummary: b ? { totalMinor, days: durationDays(b.startDate, b.endDate), allocations: totalMinor ? allocationsMinor(totalMinor, b.allocations) : [], scenarios: b.scenarios.map((s) => ({ ...s, totalMinor: scenarioTotalMinor(s) })), checks: googleBudgetChecks(b, this.today(a.tenant)) } : null,
      history: matching,
      forecast: b ? googleForecast(totalMinor, b.currency, matching, b.assumedMetrics) : null,
      scenarioForecasts: b ? b.scenarios.map((s) => ({ name: s.name, lines: googleForecast(scenarioTotalMinor(s), b.currency, matching, b.assumedMetrics) })) : [],
      checks, summary, accounts, contentProblems,
      approvals: { campaign: approvalDto(approvals.campaign), budget: approvalDto(approvals.budget) },
      research: research.items.map((s) => ({ id: s.id, title: s.title, status: s.status })),
    };
  }

  // ── Review and budget approval ─────────────────────────────────────────

  /** What the shared approval gate needs to know about a Google plan. */
  private adapter(): GateAdapter<GoogleCampaignPlan> {
    return {
      type: 'GOOGLE_ADS',
      load: getPlan,
      hash: scopeHash,
      deliverableStep: { CAMPAIGN: 'builder', BUDGET: 'budget' },
      approvalStep: APPROVAL_STEP,
      version: (scope, plan) => (scope === 'BUDGET' ? plan.budget : plan.configuration)?.version ?? null,
      nothingToApprove: { CAMPAIGN: 'Build the campaign first.', BUDGET: 'Plan the budget first.' },
      blockers: async (tenant, objectiveId, plan, scope) => {
        // A budget decision also needs the campaign settings that decide how the money is spent.
        if (scope === 'BUDGET' && !plan.configuration) return ['Build the campaign before submitting the budget.'];
        const found = scope === 'BUDGET' ? googleBudgetChecks(plan.budget!.value, this.today(tenant)) : (await this.checks(tenant, objectiveId, plan)).checks;
        return found.filter((c) => !c.ok && c.severity === 'BLOCKER').map((c) => c.label);
      },
      snapshot: (scope, plan) => (scope === 'BUDGET' ? budgetSnapshot(plan) : {
        strategyVersion: plan.strategy?.version ?? 0, keywordVersion: plan.keywords?.version ?? 0, groupingVersion: plan.grouping?.version ?? 0, audienceVersion: plan.audience?.version ?? 0, budgetVersion: plan.budget?.version ?? 0, landingVersion: plan.landing?.version ?? 0, adsVersion: plan.ads?.version ?? 0, configurationVersion: plan.configuration!.version, campaignName: plan.configuration!.value.campaign.name,
      }),
      audit: { actions: { CAMPAIGN: AUDIT_ACTIONS.GOOGLE_REVIEW, BUDGET: AUDIT_ACTIONS.GOOGLE_BUDGET_APPROVAL }, resourceType: 'GoogleCampaignPlan' },
    };
  }

  async requestApproval(req: Request, a: GoogleActor, objectiveId: string, scope: ApprovalScope, note?: string) {
    const o = await this.editable(a, objectiveId);
    return this.gate.request(req, this.objActor(a), o, scope, note);
  }

  async acknowledgeRisks(req: Request, a: GoogleActor, objectiveId: string, budgetVersion: number) {
    await this.googleObjective(a, objectiveId);
    await this.gate.acknowledge(req, this.objActor(a), objectiveId, budgetVersion);
    return this.workspace(a, objectiveId);
  }

  private async guardCompletion(objectiveId: string, stepId: string, actor: ObjectiveActor) {
    const o = await this.objectives.get(actor, objectiveId);
    if (!o.steps.some((s) => s.id === 'grouping')) return;
    const org = actor.tenant.organizationId;
    const plan = await getPlan(org, objectiveId);
    const need: Record<string, GooglePartName> = { strategy: 'strategy', keywords: 'keywords', grouping: 'grouping', audience: 'audience', budget: 'budget', landing: 'landing', ads: 'ads', builder: 'configuration' };
    const part = need[stepId];
    if (part) {
      const value = plan?.[part]?.value as unknown;
      const empty = !value || (Array.isArray(value) ? !value.length : part === 'grouping' && !(value as GoogleGrouping).groups.length);
      if (empty) throw Errors.conflict('Save this part of the plan before marking the step done.');
    }
    if (stepId === 'launch') {
      const r = await this.readiness(actor.tenant, objectiveId, plan);
      if (!r.ready || !r.preparation?.current) throw Errors.conflict('Record launch preparation for the approved versions first.');
    }
  }

  // ── Launch preparation and export ──────────────────────────────────────

  private async readiness(tenant: TenantContext, objectiveId: string, plan: GoogleCampaignPlan | null) {
    const org = tenant.organizationId;
    const [{ checks, accounts }, approvals] = await Promise.all([this.checks(tenant, objectiveId, plan), this.gate.states(org, plan, objectiveId)]);
    const label = (s: ApprovalState) => ({ NONE: 'Not requested yet.', REQUESTED: 'Waiting for a decision.', REJECTED: 'Sent back.', STALE: 'The plan changed since it was approved.', APPROVED: `Approved by ${s.record?.approverName ?? 'a reviewer'}, version ${s.record?.version}.` })[s.status];
    const items: GoogleCheck[] = [
      { id: 'campaign-approval', area: 'CONFIGURATION', label: 'The campaign is approved in its current form', ok: approvals.campaign.status === 'APPROVED', severity: 'BLOCKER', detail: label(approvals.campaign) },
      { id: 'budget-approval', area: 'BUDGET', label: 'The budget is approved in its current form', ok: approvals.budget.status === 'APPROVED', severity: 'BLOCKER', detail: label(approvals.budget) },
      ...checks.filter((c) => !c.ok),
      { id: 'account', area: 'CONFIGURATION', label: 'A Google Ads account is connected', ok: accounts.length > 0, severity: 'WARNING', detail: accounts.length ? accounts.map((x) => x.name).join(', ') : 'No Google Ads account is connected here. You can still create the campaign in Google Ads by hand.' },
    ];
    const last = plan?.preparations.at(-1) ?? null;
    const preparation = last ? { at: last.at, byName: last.byName, note: last.note, confirmations: last.confirmations, configurationVersion: last.configurationVersion, budgetVersion: last.budgetVersion, current: last.configurationHash === (await campaignHash(org, plan)) && last.budgetHash === budgetHash(plan) && approvals.campaign.status === 'APPROVED' && approvals.budget.status === 'APPROVED' } : null;
    return { ready: !items.some((c) => !c.ok && c.severity === 'BLOCKER'), items, preparation, approvals, history: (plan?.preparations ?? []).map((p) => ({ at: p.at, byName: p.byName, configurationVersion: p.configurationVersion, budgetVersion: p.budgetVersion })).reverse() };
  }

  async launch(a: GoogleActor, objectiveId: string) {
    const o = await this.googleObjective(a, objectiveId);
    const plan = await getPlan(a.tenant.organizationId, objectiveId);
    const r = await this.readiness(a.tenant, objectiveId, plan);
    return {
      ready: r.ready, items: r.items, preparation: r.preparation, history: r.history,
      approvals: { campaign: approvalDto(r.approvals.campaign), budget: approvalDto(r.approvals.budget) },
      versions: { configuration: plan?.configuration?.version ?? 0, budget: plan?.budget?.version ?? 0, keywords: plan?.keywords?.version ?? 0, ads: plan?.ads?.version ?? 0 },
      available: { configuration: Boolean(plan?.configuration), brief: Boolean(plan?.configuration), keywords: Boolean(plan?.grouping && plan?.keywords), research: Boolean(plan?.keywords), negatives: Boolean(plan?.grouping?.value.negatives.length), ads: Boolean(plan?.ads), budget: Boolean(plan?.budget), landing: Boolean(plan?.landing) },
      canRecord: o.allowed.edit && has(a.tenant, P.CAMPAIGNS_UPDATE),
      created: plan?.created ?? null,
      campaignName: plan?.configuration?.value.campaign.name || o.title,
      notice: 'Nothing here creates or launches a campaign, and no money is spent. Create the campaign yourself in Google Ads.',
    };
  }

  async recordPreparation(req: Request, a: GoogleActor, objectiveId: string, confirmations: string[], note?: string) {
    await this.editable(a, objectiveId);
    const org = a.tenant.organizationId;
    const plan = await getPlan(org, objectiveId);
    const r = await this.readiness(a.tenant, objectiveId, plan);
    if (!plan || !r.ready) throw Errors.conflict(`Not ready: ${r.items.filter((c) => !c.ok && c.severity === 'BLOCKER').slice(0, 4).map((c) => c.label).join('; ')}.`);
    const missing = GOOGLE_LAUNCH_CONFIRMATIONS.filter((c) => !confirmations.includes(c.id));
    if (missing.length) throw Errors.badRequest(`Confirm every item: ${missing.map((m) => m.label).join(' ')}`);
    const by = (await UserModel.findById(a.userId, { name: 1 }).lean<{ name: string }>())?.name ?? null;
    const record = { at: new Date().toISOString(), by: String(a.userId), byName: by, note: note ?? null, confirmations: GOOGLE_LAUNCH_CONFIRMATIONS.map((c) => c.id), configurationHash: await campaignHash(org, plan), budgetHash: budgetHash(plan), configurationVersion: plan.configuration!.version, budgetVersion: plan.budget!.version };
    await changePlan(org, objectiveId, a.userId, (p) => ({ preparations: [...p.preparations, record].slice(-20) }));
    await this.objectives.recordStepOutput(req, this.objActor(a), objectiveId, 'launch', { preparation: { at: record.at, by: record.byName, configurationVersion: record.configurationVersion, budgetVersion: record.budgetVersion, createdInGoogleAds: false } }, { type: 'STEP_SAVED', text: 'Recorded launch preparation. The campaign is created manually in Google Ads.' });
    await this.audit(req, plan._id, AUDIT_ACTIONS.GOOGLE_PREPARATION, { configurationVersion: record.configurationVersion, budgetVersion: record.budgetVersion });
    return this.launch(a, objectiveId);
  }

  /** Records that a person created the campaign in Google Ads. Nothing is created or verified here. */
  async markCreated(req: Request, a: GoogleActor, objectiveId: string, campaignName: string) {
    await this.editable(a, objectiveId);
    const org = a.tenant.organizationId;
    const plan = await getPlan(org, objectiveId);
    const r = await this.readiness(a.tenant, objectiveId, plan);
    if (!plan || !r.preparation?.current) throw Errors.conflict('Record launch preparation for the approved versions first.');
    const byName = (await UserModel.findById(a.userId, { name: 1 }).lean<{ name: string }>())?.name ?? null;
    const created = { at: new Date().toISOString(), byName, campaignName };
    await changePlan(org, objectiveId, a.userId, () => ({ created: created }));
    await this.objectives.recordStepOutput(req, this.objActor(a), objectiveId, 'launch', { created: { ...created }, createdInGoogleAds: true }, { type: 'STEP_SAVED', text: `Marked “${campaignName.slice(0, 120)}” as created in Google Ads` });
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.GOOGLE_PREPARATION, resourceType: 'GoogleCampaignPlan', resourceId: plan._id, metadata: { event: 'marked_created' } });
    return this.launch(a, objectiveId);
  }

  async unmarkCreated(req: Request, a: GoogleActor, objectiveId: string) {
    await this.editable(a, objectiveId);
    const org = a.tenant.organizationId;
    const plan = await getPlan(org, objectiveId);
    if (plan?.created) {
      await changePlan(org, objectiveId, a.userId, () => ({ created: null }));
      await this.objectives.recordStepOutput(req, this.objActor(a), objectiveId, 'launch', { created: null, createdInGoogleAds: false }, { type: 'STEP_SAVED', text: 'Removed the “created” mark' });
      await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.GOOGLE_PREPARATION, resourceType: 'GoogleCampaignPlan', resourceId: plan._id, metadata: { event: 'unmarked_created' } });
    }
    return this.launch(a, objectiveId);
  }

  async export(req: Request, a: GoogleActor, objectiveId: string, kind: ExportKind) {
    const o = await this.googleObjective(a, objectiveId);
    const org = a.tenant.organizationId;
    const plan = await getPlan(org, objectiveId);
    if (!plan) throw Errors.conflict('There is nothing to export yet.');
    const approvals = await this.gate.states(org, plan, objectiveId);
    const file = exportFile(kind, plan, o.title, { campaign: approvals.campaign.status, budget: approvals.budget.status, budgetApprovedBy: approvals.budget.status === 'APPROVED' ? (approvals.budget.record?.approverName ?? null) : null });
    await this.audit(req, plan._id, AUDIT_ACTIONS.GOOGLE_EXPORT, { kind, approved: approvals.campaign.status === 'APPROVED' && approvals.budget.status === 'APPROVED' });
    return file;
  }

  // ── Measurement ────────────────────────────────────────────────────────

  async measurement(a: GoogleActor, objectiveId: string, q: GoogleMeasurementQuery) {
    const o = await this.googleObjective(a, objectiveId);
    const org = a.tenant.organizationId;
    const plan = await getPlan(org, objectiveId);
    const available = await CampaignModel.find({ organizationId: org, provider: 'GOOGLE_ADS', removedAt: null }, { name: 1, channelType: 1, status: 1, lastSyncedAt: 1, externalId: 1, adAccountId: 1 }).sort({ lastSyncedAt: -1 }).limit(100).lean<Campaign[]>();
    // Nothing is measured until a person says the campaign exists. Then campaigns with its name are found by themselves.
    const created = plan?.created ?? null;
    const matched = created ? (await CampaignModel.find({ organizationId: org, provider: 'GOOGLE_ADS', removedAt: null }, { name: 1 }).limit(2000).lean<Array<Pick<Campaign, '_id' | 'name'>>>()).filter((c) => sameCampaignName(c.name, created.campaignName)).map((c) => c._id) : [];
    const linked = (plan?.linkedCampaignIds ?? []).filter((id) => available.some((c) => String(c._id) === String(id)));
    const shown = created ? [...new Set([...matched, ...linked].map(String))].slice(0, 10) : [];
    // A matched campaign can be older than the ones listed for linking.
    const missing = shown.filter((x) => !available.some((c) => String(c._id) === x));
    if (missing.length) available.push(...(await CampaignModel.find({ organizationId: org, _id: { $in: missing.map((x) => new Types.ObjectId(x)) } }).lean<Campaign[]>()));
    const query = { preset: q.preset, compare: q.compare === 'true', ...(q.from && { from: q.from }), ...(q.to && { to: q.to }) };
    const results = [];
    for (const id of shown) {
      const campaign = available.find((c) => String(c._id) === String(id))!;
      const d = await this.analytics.campaignDetail(a.tenant, String(id), query as never);
      const scope = { campaignExternalIds: [campaign.externalId], adAccountId: campaign.adAccountId, from: d.range.from, to: d.range.to, limit: 30 };
      const [keywords, searchTerms] = await Promise.all([pastTerms(org, 'KEYWORD', this.today(a.tenant), scope), pastTerms(org, 'SEARCH_TERM', this.today(a.tenant), scope)]);
      results.push({ campaignId: String(id), name: d.campaign.name, status: d.campaign.status, channelType: d.campaign.channelType, accountName: d.campaign.accountName, currency: d.kpis.currency, current: d.kpis.current, previous: d.kpis.previous, range: d.range, previousRange: d.previousRange, adGroups: d.adGroups.slice(0, 20), keywords, searchTerms, lastSyncedAt: d.campaign.lastSyncedAt, metricsSyncedAt: d.campaign.metricsSyncedAt });
    }
    return {
      available: available.map((c) => ({ id: String(c._id), name: c.name, channelType: c.channelType, status: c.status, lastSyncedAt: iso(c.lastSyncedAt) })),
      created, matched: matched.map(String), linked: linked.map(String), results, notes: plan?.measurementNotes ?? [],
      source: available.length ? 'Synchronized from the connected Google Ads account.' : 'No Google Ads campaigns are synchronized. Connect a Google Ads account in Integrations to see results here.',
      editable: o.allowed.edit && has(a.tenant, P.CAMPAIGNS_UPDATE),
    };
  }

  /** Links synchronized Google campaigns (created by a person in Google Ads) to this objective for measurement. */
  async linkCampaigns(req: Request, a: GoogleActor, objectiveId: string, campaignIds: string[]) {
    await this.editable(a, objectiveId);
    const org = a.tenant.organizationId;
    const found = await CampaignModel.countDocuments({ organizationId: org, provider: 'GOOGLE_ADS', _id: { $in: campaignIds.map((x) => new Types.ObjectId(x)) } });
    if (found !== campaignIds.length) throw Errors.badRequest('Only synchronized Google Ads campaigns of this organization can be linked.');
    const plan = await changePlan(org, objectiveId, a.userId, () => ({ linkedCampaignIds: campaignIds.map((x) => new Types.ObjectId(x)) }));
    await this.objectives.recordStepOutput(req, this.objActor(a), objectiveId, 'measurement', { linkedCampaigns: campaignIds }, { type: 'STEP_SAVED', text: `Linked ${campaignIds.length} Google campaign${campaignIds.length === 1 ? '' : 's'} for measurement` });
    await this.audit(req, plan._id, AUDIT_ACTIONS.GOOGLE_MEASUREMENT, { linked: campaignIds.length });
    return this.measurement(a, objectiveId, { preset: 'last_30_days', compare: 'true' });
  }

  async addMeasurementNote(req: Request, a: GoogleActor, objectiveId: string, input: GoogleMeasurementNoteInput) {
    await this.editable(a, objectiveId);
    const org = a.tenant.organizationId;
    const by = (await UserModel.findById(a.userId, { name: 1 }).lean<{ name: string }>())?.name ?? null;
    const note = { id: newId('n'), at: new Date().toISOString(), observedOn: input.observedOn ?? null, by, note: input.note, metrics: (input.metrics as Record<string, number> | undefined) ?? null };
    const plan = await changePlan(org, objectiveId, a.userId, (p) => {
      if (p.measurementNotes.length >= GOOGLE_LIMITS.notes) throw Errors.conflict('This objective holds the maximum number of notes.');
      return { measurementNotes: [...p.measurementNotes, note] };
    });
    await this.objectives.recordStepOutput(req, this.objActor(a), objectiveId, 'measurement', { notes: plan.measurementNotes.length }, { type: 'STEP_SAVED', text: 'Added a manual measurement note' });
    await this.audit(req, plan._id, AUDIT_ACTIONS.GOOGLE_MEASUREMENT, { note: true });
    return this.measurement(a, objectiveId, { preset: 'last_30_days', compare: 'true' });
  }
}
