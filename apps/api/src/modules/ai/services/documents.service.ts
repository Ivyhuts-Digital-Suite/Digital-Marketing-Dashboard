import type { Request } from 'express';
import { Types } from 'mongoose';
import { AUDIT_ACTIONS, canTransitionDocument, canTransitionRecommendation, DOCUMENT_STATUS_LABELS, PERMISSIONS, RECOMMENDATION_STATUS_LABELS, type DocumentStatus, type RecommendationStatus } from '@mp/shared';
import type { AiPage, AnalysisReportDto, GenerationMetaDto, RecommendationDto, ResearchReportDto, ReviewEntryDto, StrategyContentDto, StrategyDto } from '@mp/types';
import type { DocumentDecisionInput, RecommendationDecisionInput, RecommendationsQuery } from '@mp/validators';
import type { AppContext } from '../../../app-context';
import { AppError, Errors } from '../../../lib/errors';
import { RefResolver } from '../../crm/references';
import { AnalysisReportModel, RecommendationModel, ResearchReportModel, StrategyModel, type AnalysisReport, type GenerationMeta, type Recommendation, type ResearchReport, type ReviewEntry, type Strategy } from '../models/documents.models';
import { documentAccess, has, type AiActor } from '../runtime/tenant';
import { emitIntelligenceEvent } from '../../intelligence/events';

type DocKind = 'research' | 'strategy' | 'analysis';
const MODELS = { research: ResearchReportModel, strategy: StrategyModel, analysis: AnalysisReportModel } as const;
const AUDIT_TYPE = { research: 'ResearchReport', strategy: 'Strategy', analysis: 'AnalysisReport' } as const;
const REC_ACTION_TARGET: Record<RecommendationDecisionInput['action'], RecommendationStatus> = { submit: 'PENDING_REVIEW', accept: 'ACCEPTED', reject: 'REJECTED', archive: 'ARCHIVED', reopen: 'PENDING_REVIEW', start: 'IN_PROGRESS', complete: 'COMPLETED' };
const ACTION_TARGET: Record<DocumentDecisionInput['action'], DocumentStatus> = { submit: 'PENDING_REVIEW', accept: 'ACCEPTED', reject: 'REJECTED', archive: 'ARCHIVED', reopen: 'PENDING_REVIEW' };

const meta = (m: GenerationMeta): GenerationMetaDto => ({ provider: m.provider as GenerationMetaDto['provider'], model: m.model, executionId: m.executionId ? String(m.executionId) : null, contextVersion: m.contextVersion, generatedAt: new Date(m.generatedAt).toISOString(), fallbackFrom: m.fallbackFrom });
const page = <T>(items: T[], p: number, limit: number, total: number): AiPage<T> => ({ items, pagination: { page: p, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) } });

/**
 * Stored AI documents and review. Accepting a strategy or recommendation records approval of
 * a proposal; it never executes changes anywhere.
 */
export class AiDocumentsService {
  constructor(private readonly ctx: AppContext) {}

  private filter(actor: AiActor, extra: Record<string, unknown> = {}) {
    return { organizationId: actor.tenant.organizationId, ...extra, ...documentAccess(actor.viewer) };
  }

  private history(h: ReviewEntry[], refs: RefResolver): ReviewEntryDto[] {
    return h.map((e) => ({ from: e.from, to: e.to, by: refs.user(e.by), at: new Date(e.at).toISOString(), note: e.note }));
  }

  // ── Research ───────────────────────────────────────────────────────────────

  private researchDto(r: ResearchReport, refs: RefResolver): ResearchReportDto {
    return {
      id: String(r._id),
      type: r.type,
      topic: r.topic,
      objective: r.objective,
      mode: r.mode,
      summary: r.summary,
      findings: r.findings.map((f) => ({ claim: f.claim, kind: f.kind as ResearchReportDto['findings'][number]['kind'], sourceIds: f.sourceIds, confidence: f.confidence, detail: f.detail })),
      sources: r.sources.map((s) => ({ ...s, retrievedAt: new Date(s.retrievedAt).toISOString() })),
      limitations: r.limitations,
      status: r.status,
      version: r.thread,
      docVersion: r.version,
      previousVersionId: r.previousVersionId ? String(r.previousVersionId) : null,
      createdBy: refs.user(r.createdBy),
      createdAt: r.createdAt.toISOString(),
      meta: meta(r.meta),
    };
  }

  async listResearch(actor: AiActor, q: { status?: DocumentStatus | undefined; page: number; limit: number }) {
    const filter = this.filter(actor, q.status ? { status: q.status } : { status: { $ne: 'ARCHIVED' } });
    const [rows, total] = await Promise.all([ResearchReportModel.find(filter).sort({ createdAt: -1 }).skip((q.page - 1) * q.limit).limit(q.limit).lean<ResearchReport[]>(), ResearchReportModel.countDocuments(filter)]);
    const refs = await new RefResolver(actor.tenant, actor.viewer).load({ users: rows.map((r) => r.createdBy) });
    return page(rows.map((r) => this.researchDto(r, refs)), q.page, q.limit, total);
  }

  async research(actor: AiActor, id: string) {
    const r = await ResearchReportModel.findOne(this.filter(actor, { _id: new Types.ObjectId(id) })).lean<ResearchReport>();
    if (!r) throw Errors.notFound('Research report');
    const refs = await new RefResolver(actor.tenant, actor.viewer).load({ users: [r.createdBy] });
    return this.researchDto(r, refs);
  }

  // ── Strategy ───────────────────────────────────────────────────────────────

  private strategyDto(s: Strategy, refs: RefResolver): StrategyDto {
    const inputs = s.inputs as Record<string, unknown>;
    return {
      id: String(s._id),
      title: s.title,
      status: s.status,
      version: s.version,
      revision: s.revision,
      rootId: String(s.rootId),
      previousId: s.previousId ? String(s.previousId) : null,
      supersededById: s.supersededById ? String(s.supersededById) : null,
      origin: inputs.origin === 'AUTO' ? ('AUTO' as const) : ('MANUAL' as const),
      inputs: { objective: String(inputs.objective ?? ''), audience: (inputs.audience as string) ?? null, channels: (inputs.channels as string[]) ?? [], horizonMonths: Number(inputs.horizonMonths ?? 3), budgetNote: (inputs.budgetNote as string) ?? null, researchIds: (inputs.researchIds as string[]) ?? [], revisionInstructions: (inputs.revisionInstructions as string) ?? null },
      content: s.content as unknown as StrategyContentDto,
      outdated: s.outdated ? { since: s.outdated.since.toISOString(), reasons: s.outdated.reasons.map((r) => ({ type: r.type, summary: r.summary, at: r.at.toISOString() })) } : null,
      crmScope: s.crmScope,
      reviewHistory: this.history(s.reviewHistory, refs),
      createdBy: refs.user(s.createdBy),
      createdAt: s.createdAt.toISOString(),
      meta: meta(s.meta),
    };
  }

  async listStrategies(actor: AiActor, q: { status?: DocumentStatus | undefined; page: number; limit: number }) {
    const filter = this.filter(actor, q.status ? { status: q.status } : { status: { $ne: 'ARCHIVED' } });
    const [rows, total] = await Promise.all([StrategyModel.find(filter).sort({ createdAt: -1 }).skip((q.page - 1) * q.limit).limit(q.limit).lean<Strategy[]>(), StrategyModel.countDocuments(filter)]);
    const refs = await new RefResolver(actor.tenant, actor.viewer).load({ users: rows.flatMap((r) => [r.createdBy, ...r.reviewHistory.map((h) => h.by)]) });
    return page(rows.map((r) => this.strategyDto(r, refs)), q.page, q.limit, total);
  }

  async strategy(actor: AiActor, id: string) {
    const s = await StrategyModel.findOne(this.filter(actor, { _id: new Types.ObjectId(id) })).lean<Strategy>();
    if (!s) throw Errors.notFound('Strategy');
    const revisions = await StrategyModel.find(this.filter(actor, { rootId: s.rootId }), { _id: 1, revision: 1, status: 1, createdAt: 1 }).sort({ revision: -1 }).lean();
    const refs = await new RefResolver(actor.tenant, actor.viewer).load({ users: [s.createdBy, ...s.reviewHistory.map((h) => h.by)] });
    return { strategy: this.strategyDto(s, refs), revisions: revisions.map((r) => ({ id: String(r._id), revision: r.revision, status: r.status, createdAt: r.createdAt.toISOString() })) };
  }

  /** Markdown export of a strategy (advisory document). */
  async exportStrategy(req: Request, actor: AiActor, id: string) {
    const { strategy: s } = await this.strategy(actor, id);
    const c = s.content;
    const list = (items: string[]) => items.map((i) => `- ${i}`).join('\n') || '- (none)';
    const md = [
      `# ${s.title}`,
      `Status: ${DOCUMENT_STATUS_LABELS[s.status]} · Revision ${s.revision} · Generated ${s.meta.generatedAt.slice(0, 10)} by ${s.meta.provider === 'test' ? 'the test provider (not real AI)' : `${s.meta.provider} ${s.meta.model}`}`,
      '> Advisory document. Nothing in it has been executed. KPI targets and outcomes are estimates, not guarantees.',
      `## Executive summary\n${c.executiveSummary}`,
      `## Business objective\n${c.businessObjective}`,
      `## Current situation\n${c.currentSituation}`,
      `## Evidence\n${c.evidence.map((e) => `- **${e.id}** ${e.label}: ${e.value} _(${e.source})_`).join('\n') || '- (none cited)'}`,
      `## Target audience\n${c.targetAudience}`,
      `## Positioning\n${c.positioning}`,
      `## Channel strategy\n${c.channelStrategy.map((ch) => `- **${ch.channel}** — ${ch.role}. ${ch.rationale}${ch.evidenceIds.length ? ` (evidence: ${ch.evidenceIds.join(', ')})` : ''}`).join('\n') || '- (none)'}`,
      `## Campaign objectives\n${list(c.campaignObjectives)}`,
      `## Campaign themes\n${c.campaignThemes.map((t) => `- **${t.theme}** — ${t.description}`).join('\n') || '- (none)'}`,
      `## Budget allocation (suggestion)\n${c.budgetAllocation.map((b) => `- **${b.channel}**: ${b.share} — ${b.rationale}`).join('\n') || '- (none)'}`,
      `## KPI targets (estimates)\n${c.kpiTargets.map((k) => `- **${k.kpi}**: ${k.target} — basis: ${k.basis}`).join('\n') || '- (none)'}`,
      `## Timeline\n${c.timeline.map((t) => `- **${t.period}**: ${t.activities.join('; ')}`).join('\n') || '- (none)'}`,
      `## Risks\n${list(c.risks)}`,
      `## Assumptions\n${list(c.assumptions)}`,
      `## Measurement plan\n${c.measurementPlan}`,
      `## Expected outcomes\n${c.expectedOutcomes.map((o) => `- (${o.label === 'ESTIMATE' ? 'estimate' : 'hypothesis'}) ${o.outcome}`).join('\n') || '- (none)'}`,
    ].join('\n\n');
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.AI_DOCUMENT_EXPORT, resourceType: 'Strategy', resourceId: id, metadata: { type: 'strategy_markdown' } });
    return { filename: `strategy-${s.id}.md`, markdown: md };
  }

  // ── Analysis ───────────────────────────────────────────────────────────────

  private analysisDto(a: AnalysisReport, refs: RefResolver, recommendationIds: string[]): AnalysisReportDto {
    return { id: String(a._id), range: a.range, comparison: a.comparison, summary: a.summary, findings: a.findings as unknown as AnalysisReportDto['findings'], dataQuality: a.dataQuality, crmScope: a.crmScope, status: a.status, createdBy: refs.user(a.createdBy), createdAt: a.createdAt.toISOString(), meta: meta(a.meta), recommendationIds };
  }

  async listAnalyses(actor: AiActor, q: { status?: DocumentStatus | undefined; page: number; limit: number }) {
    const filter = this.filter(actor, q.status ? { status: q.status } : { status: { $ne: 'ARCHIVED' } });
    const [rows, total] = await Promise.all([AnalysisReportModel.find(filter).sort({ createdAt: -1 }).skip((q.page - 1) * q.limit).limit(q.limit).lean<AnalysisReport[]>(), AnalysisReportModel.countDocuments(filter)]);
    const refs = await new RefResolver(actor.tenant, actor.viewer).load({ users: rows.map((r) => r.createdBy) });
    return page(rows.map((r) => this.analysisDto(r, refs, [])), q.page, q.limit, total);
  }

  async analysis(actor: AiActor, id: string) {
    const a = await AnalysisReportModel.findOne(this.filter(actor, { _id: new Types.ObjectId(id) })).lean<AnalysisReport>();
    if (!a) throw Errors.notFound('Analysis');
    const recs = await RecommendationModel.find(this.filter(actor, { 'source.id': a._id }), { _id: 1 }).lean();
    const refs = await new RefResolver(actor.tenant, actor.viewer).load({ users: [a.createdBy] });
    return this.analysisDto(a, refs, recs.map((r) => String(r._id)));
  }

  // ── Decisions ──────────────────────────────────────────────────────────────

  /** Review transition with history; acceptance / rejection need the review permission. */
  async decide(req: Request, actor: AiActor, kind: DocKind, id: string, body: DocumentDecisionInput) {
    const model = MODELS[kind] as unknown as typeof StrategyModel;
    const doc = await model.findOne(this.filter(actor, { _id: new Types.ObjectId(id) })).lean<{ _id: Types.ObjectId; status: DocumentStatus; version: number }>();
    if (!doc) throw Errors.notFound('Document');
    const to = ACTION_TARGET[body.action];
    if (body.action === 'reopen' && doc.status !== 'REJECTED') throw new AppError(409, 'CONFLICT', 'Only rejected documents can be reopened');
    if (!canTransitionDocument(doc.status, to)) throw new AppError(409, 'CONFLICT', `A ${DOCUMENT_STATUS_LABELS[doc.status].toLowerCase()} document cannot be moved to ${DOCUMENT_STATUS_LABELS[to].toLowerCase()}`);
    if ((to === 'ACCEPTED' || to === 'REJECTED') && !has(actor.tenant, PERMISSIONS.AI_RECOMMENDATIONS_REVIEW)) throw Errors.forbidden('Accepting or rejecting proposals requires the review permission');
    const entry: ReviewEntry = { from: doc.status, to, by: actor.userId, at: new Date(), note: body.note ?? null };
    const r = await model.updateOne({ _id: doc._id, organizationId: actor.tenant.organizationId, version: body.version, status: doc.status }, { $set: { status: to }, $push: { reviewHistory: entry }, $inc: { version: 1 } });
    if (r.matchedCount !== 1) throw Errors.conflict('The document was changed by someone else. Reload and try again.');
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.AI_DOCUMENT_DECISION, resourceType: AUDIT_TYPE[kind], resourceId: doc._id, metadata: { from: doc.status, to, hasNote: Boolean(body.note) } });
    if (kind === 'strategy' && to === 'ACCEPTED') await this.supersedeEarlier(req, actor, doc._id);
    if (kind === 'strategy' && to === 'ACCEPTED') await emitIntelligenceEvent(actor.tenant.organizationId, 'strategy.accepted', 'A strategy was accepted', { type: 'Strategy', id: String(doc._id) }).catch(() => undefined);
    if (kind === 'research' && to === 'ACCEPTED') await emitIntelligenceEvent(actor.tenant.organizationId, 'research.updated', 'Research was accepted', { type: 'ResearchReport', id: String(doc._id) }).catch(() => undefined);
  }

  /**
   * An approved revision replaces the approved revisions before it. The earlier ones are archived,
   * pointed at their replacement, and keep their approval record: approved direction is never
   * overwritten or deleted.
   */
  private async supersedeEarlier(req: Request, actor: AiActor, id: Types.ObjectId) {
    const org = actor.tenant.organizationId;
    const accepted = await StrategyModel.findOne({ _id: id, organizationId: org }, { rootId: 1, previousId: 1, revision: 1 }).lean<Pick<Strategy, '_id' | 'rootId' | 'previousId' | 'revision'>>();
    if (!accepted || !accepted.previousId) return;
    const earlier = await StrategyModel.find({ organizationId: org, rootId: accepted.rootId, status: 'ACCEPTED', _id: { $ne: id }, revision: { $lt: accepted.revision } }, { _id: 1, version: 1 }).lean();
    for (const e of earlier) {
      const entry: ReviewEntry = { from: 'ACCEPTED', to: 'ARCHIVED', by: actor.userId, at: new Date(), note: `Superseded by revision ${accepted.revision}` };
      const r = await StrategyModel.updateOne({ _id: e._id, organizationId: org, status: 'ACCEPTED' }, { $set: { status: 'ARCHIVED', supersededById: id }, $push: { reviewHistory: entry }, $inc: { version: 1 } });
      if (r.matchedCount === 1) await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.STRATEGY_SUPERSEDED, resourceType: 'Strategy', resourceId: e._id, metadata: { supersededBy: String(id), revision: accepted.revision } });
    }
  }

  // ── Recommendations ────────────────────────────────────────────────────────

  private recommendationDto(r: Recommendation, refs: RefResolver): RecommendationDto {
    return {
      id: String(r._id),
      agentId: r.agentId,
      source: { type: r.source.type, id: r.source.id ? String(r.source.id) : null, label: r.source.label },
      title: r.title,
      description: r.description,
      proposedAction: r.proposedAction ?? '',
      businessObjective: r.businessObjective ?? '',
      nextAction: r.nextAction ?? null,
      related: r.related ?? [],
      findingClass: r.findingClass ?? 'INTERPRETATION',
      evidenceCheckedAt: r.evidenceCheckedAt ? r.evidenceCheckedAt.toISOString() : null,
      updatedAt: r.updatedAt.toISOString(),
      category: r.category,
      priority: r.priority,
      evidence: r.evidence,
      expectedBenefit: r.expectedBenefit,
      assumptions: r.assumptions,
      risks: r.risks,
      confidence: r.confidence,
      status: r.status,
      reviewBy: r.reviewBy ? r.reviewBy.toISOString() : null,
      history: this.history(r.history, refs),
      createdAt: r.createdAt.toISOString(),
      version: r.version,
    };
  }

  async recommendations(actor: AiActor, q: RecommendationsQuery) {
    const filter = this.filter(actor, { ...(q.status ? { status: q.status } : { status: { $ne: 'ARCHIVED' } }), ...(q.category && { category: q.category }), ...(q.sourceId && { 'source.id': new Types.ObjectId(q.sourceId) }) });
    const [rows, total] = await Promise.all([RecommendationModel.find(filter).sort({ createdAt: -1 }).skip((q.page - 1) * q.limit).limit(q.limit).lean<Recommendation[]>(), RecommendationModel.countDocuments(filter)]);
    const refs = await new RefResolver(actor.tenant, actor.viewer).load({ users: rows.flatMap((r) => r.history.map((h) => h.by)) });
    return page(rows.map((r) => this.recommendationDto(r, refs)), q.page, q.limit, total);
  }

  async decideRecommendation(req: Request, actor: AiActor, id: string, body: RecommendationDecisionInput) {
    const rec = await RecommendationModel.findOne(this.filter(actor, { _id: new Types.ObjectId(id) })).lean<Recommendation>();
    if (!rec) throw Errors.notFound('Recommendation');
    const to = REC_ACTION_TARGET[body.action];
    if (body.action === 'reopen' && rec.status !== 'REJECTED' && rec.status !== 'EXPIRED') throw new AppError(409, 'CONFLICT', 'Only rejected or expired recommendations can be reopened');
    if (!canTransitionRecommendation(rec.status, to)) throw new AppError(409, 'CONFLICT', `A ${RECOMMENDATION_STATUS_LABELS[rec.status].toLowerCase()} recommendation cannot be moved to ${RECOMMENDATION_STATUS_LABELS[to].toLowerCase()}`);
    if ((to === 'ACCEPTED' || to === 'REJECTED') && !has(actor.tenant, PERMISSIONS.AI_RECOMMENDATIONS_REVIEW)) throw Errors.forbidden('Accepting or rejecting recommendations requires the review permission');
    const entry: ReviewEntry = { from: rec.status, to, by: actor.userId, at: new Date(), note: body.note ?? null };
    const r = await RecommendationModel.updateOne({ _id: rec._id, organizationId: rec.organizationId, version: body.version, status: rec.status }, { $set: { status: to }, $push: { history: entry }, $inc: { version: 1 } });
    if (r.matchedCount !== 1) throw Errors.conflict('The recommendation was changed by someone else. Reload and try again.');
    // Approval only: no campaign, budget, lead, contact or deal is changed by a decision.
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.AI_RECOMMENDATION_DECISION, resourceType: 'Recommendation', resourceId: rec._id, metadata: { from: rec.status, to, category: rec.category, hasNote: Boolean(body.note) } });
    const refs = await new RefResolver(actor.tenant, actor.viewer).load({ users: [...rec.history.map((h) => h.by), actor.userId] });
    return this.recommendationDto({ ...rec, status: to, history: [...rec.history, entry], version: rec.version + 1 }, refs);
  }
}
