import { createHash } from 'node:crypto';
import type { Types } from 'mongoose';
import type { EvidenceSignalDto, StrategyReadinessDto } from '@mp/types';
import { BrainItemModel, BrainProfileModel } from '../../ai/models/brain.models';
import { AnalysisReportModel, RecommendationModel, ResearchReportModel } from '../../ai/models/documents.models';
import { LeadModel } from '../../leads/models/lead.model';
import { PerformanceMetricModel } from '../../performance/models/performance-metric.model';
import { CompetitorAdModel, CompetitorAnalysisModel, CompetitorModel, MarketTrendModel } from '../models';
import { CONFIRMED_DISCOVERY } from '../confirmed';

const DAY = 86_400_000;
const isoDay = (d: Date) => d.toISOString().slice(0, 10);

/** The facts about an organization's evidence that decide whether a strategy can be written, and when it is out of date. */
export interface StrategySignals {
  business: { objective: string | null; updatedAt: Date | null };
  research: { count: number; latestId: string | null; latestAt: Date | null };
  competitors: { confirmed: number; ads: number; analysisId: string | null; analysisAt: Date | null };
  trends: { count: number; latestAt: Date | null };
  analysis: { id: string | null; at: Date | null };
  performance: { present: boolean };
  crm: { leads: number };
  recommendations: { approved: number; ids: string[]; latestAt: Date | null };
}

/** Reads the signals with organization-scoped queries only (counts and timestamps, no content). */
export async function gatherSignals(org: Types.ObjectId, now = new Date()): Promise<StrategySignals> {
  const field = (profile: { fields?: unknown } | null, key: string) => {
    const f = (profile?.fields as Record<string, { value?: string | null; verification?: string } | undefined> | undefined)?.[key];
    return f?.value && f.verification !== 'REJECTED' ? f.value.trim() : null;
  };
  const [profile, objectives, research, confirmed, compAnalysis, trends, report, perf, leads, recs] = await Promise.all([
    BrainProfileModel.findOne({ organizationId: org }, { fields: 1, updatedAt: 1 }).lean<{ fields?: unknown; updatedAt?: Date }>(),
    BrainItemModel.find({ organizationId: org, kind: 'OBJECTIVE', archivedAt: null, verification: { $ne: 'REJECTED' } }, { title: 1, updatedAt: 1 }).sort({ createdAt: 1 }).limit(5).lean<Array<{ title: string; updatedAt: Date }>>(),
    ResearchReportModel.find({ organizationId: org, status: { $in: ['PENDING_REVIEW', 'ACCEPTED'] } }, { createdAt: 1 }).sort({ createdAt: -1 }).limit(20).lean<Array<{ _id: Types.ObjectId; createdAt: Date }>>(),
    CompetitorModel.find({ organizationId: org, status: 'TRACKED', discoveryStatus: CONFIRMED_DISCOVERY }, { _id: 1 }).lean<Array<{ _id: Types.ObjectId }>>(),
    CompetitorAnalysisModel.findOne({ organizationId: org, competitorId: null }, { generatedAt: 1 }).sort({ generatedAt: -1 }).lean<{ _id: Types.ObjectId; generatedAt: Date }>(),
    MarketTrendModel.find({ organizationId: org, status: 'ACTIVE' }, { lastSeenAt: 1 }).sort({ lastSeenAt: -1 }).limit(50).lean<Array<{ lastSeenAt: Date }>>(),
    AnalysisReportModel.findOne({ organizationId: org }, { createdAt: 1 }).sort({ createdAt: -1 }).lean<{ _id: Types.ObjectId; createdAt: Date }>(),
    PerformanceMetricModel.exists({ organizationId: org, date: { $gte: isoDay(new Date(now.getTime() - 90 * DAY)) } }),
    LeadModel.countDocuments({ organizationId: org, isTest: { $ne: true } }).limit(1000),
    RecommendationModel.find({ organizationId: org, status: 'ACCEPTED' }, { updatedAt: 1 }).sort({ updatedAt: -1 }).limit(50).lean<Array<{ _id: Types.ObjectId; updatedAt: Date }>>(),
  ]);
  const ads = confirmed.length ? await CompetitorAdModel.countDocuments({ organizationId: org, competitorId: { $in: confirmed.map((c) => c._id) } }).limit(1000) : 0;
  const description = field(profile, 'description');
  const name = field(profile, 'businessName');
  const objective = objectives.length ? objectives.map((o) => o.title).join('; ') : description ? `Grow qualified leads and revenue for ${name ?? 'the business'}: ${description.slice(0, 600)}` : null;
  const touched = [profile?.updatedAt, ...objectives.map((o) => o.updatedAt)].filter((d): d is Date => d instanceof Date);
  return {
    business: { objective, updatedAt: touched.length ? new Date(Math.max(...touched.map((d) => d.getTime()))) : null },
    research: { count: research.length, latestId: research[0] ? String(research[0]._id) : null, latestAt: research[0]?.createdAt ?? null },
    competitors: { confirmed: confirmed.length, ads, analysisId: compAnalysis ? String(compAnalysis._id) : null, analysisAt: compAnalysis?.generatedAt ?? null },
    trends: { count: trends.length, latestAt: trends[0]?.lastSeenAt ?? null },
    analysis: { id: report ? String(report._id) : null, at: report?.createdAt ?? null },
    performance: { present: Boolean(perf) },
    crm: { leads },
    recommendations: { approved: recs.length, ids: recs.map((r) => String(r._id)), latestAt: recs[0]?.updatedAt ?? null },
  };
}

const iso = (d: Date | null) => (d ? d.toISOString() : null);

/**
 * Whether there is enough real evidence to write a strategy. A business description or goal is
 * required. Beyond that, one source of evidence allows a limited strategy that must disclose its
 * limits, and two or more allow a full one. Nothing about paid advertising is required: a business
 * with no ad history is served by research, competitors, trends and its own context.
 */
export function assessReadiness(s: StrategySignals): StrategyReadinessDto {
  const signals: EvidenceSignalDto[] = [
    { id: 'BUSINESS', label: 'Business context', present: Boolean(s.business.objective), detail: s.business.objective ? 'A description or goals of the business are recorded.' : 'No business description or goals are recorded.', updatedAt: iso(s.business.updatedAt) },
    { id: 'RESEARCH', label: 'Market research', present: s.research.count > 0, detail: s.research.count ? `${s.research.count} research report${s.research.count === 1 ? '' : 's'}.` : 'No market, audience or industry research yet.', updatedAt: iso(s.research.latestAt) },
    { id: 'COMPETITORS', label: 'Competitor intelligence', present: s.competitors.ads > 0 || Boolean(s.competitors.analysisId), detail: s.competitors.ads ? `${s.competitors.ads} competitor ads from ${s.competitors.confirmed} confirmed competitor${s.competitors.confirmed === 1 ? '' : 's'}.` : 'No competitor ads collected or analysed.', updatedAt: iso(s.competitors.analysisAt) },
    { id: 'TRENDS', label: 'Market trends', present: s.trends.count > 0, detail: s.trends.count ? `${s.trends.count} dated market trend${s.trends.count === 1 ? '' : 's'}.` : 'No market trends found yet.', updatedAt: iso(s.trends.latestAt) },
    { id: 'ANALYSIS', label: 'Analysis of your marketing', present: Boolean(s.analysis.id) || s.performance.present, detail: s.analysis.id ? 'An analysis of your marketing results exists.' : s.performance.present ? 'Advertising data exists; no analysis has been written yet.' : 'No advertising data or analysis yet.', updatedAt: iso(s.analysis.at) },
    { id: 'CRM', label: 'Leads and sales (CRM)', present: s.crm.leads > 0, detail: s.crm.leads ? 'CRM leads exist.' : 'No CRM leads yet.', updatedAt: null },
    { id: 'RECOMMENDATIONS', label: 'Approved recommendations', present: s.recommendations.approved > 0, detail: s.recommendations.approved ? `${s.recommendations.approved} approved.` : 'None approved yet.', updatedAt: iso(s.recommendations.latestAt) },
  ];
  const present = (id: EvidenceSignalDto['id']) => signals.find((x) => x.id === id)!.present;
  // CRM and recommendations enrich a strategy but are not evidence of the market or of results on their own.
  const categories = (['RESEARCH', 'COMPETITORS', 'TRENDS', 'ANALYSIS'] as const).filter(present).length;
  const business = present('BUSINESS');
  const level: StrategyReadinessDto['level'] = !business || categories === 0 ? 'INSUFFICIENT' : categories >= 2 ? 'FULL' : 'LIMITED';

  const catalog: Record<EvidenceSignalDto['id'], { what: string; why: string; label: string; href: string }> = {
    BUSINESS: { what: 'Describe the business and its goals', why: 'A strategy has to serve a stated objective. Without one it would be generic.', label: 'Open Marketing Brain', href: '/intelligence/brain' },
    RESEARCH: { what: 'Run market or audience research', why: 'Research shows who the audience is and what the market looks like, which is the main evidence when there is no advertising history.', label: 'Open Discover', href: '/workflow/discover' },
    COMPETITORS: { what: 'Confirm competitors and collect their ads', why: 'It shows how the market positions itself, so the strategy can differentiate.', label: 'Open Discover', href: '/workflow/discover' },
    TRENDS: { what: 'Scan market trends', why: 'Dated trends show where demand is moving.', label: 'Open trends', href: '/intelligence/trends' },
    ANALYSIS: { what: 'Connect advertising data or run an analysis', why: 'Your own results show what already works and where money is wasted.', label: 'Open Analyse', href: '/workflow/analyse' },
    CRM: { what: 'Add CRM leads', why: 'Lead quality and sales results show which audiences and channels produce customers.', label: 'Open the CRM', href: '/crm/leads' },
    RECOMMENDATIONS: { what: 'Approve recommendations', why: 'Approved actions can be grouped into the strategy’s initiatives.', label: 'Open recommendations', href: '/intelligence/recommendations' },
  };
  // When blocked, list what unlocks generation; when limited, list what would make it better.
  const wanted: Array<EvidenceSignalDto['id']> = level === 'INSUFFICIENT' ? (business ? ['RESEARCH', 'COMPETITORS', 'ANALYSIS', 'TRENDS'] : ['BUSINESS', 'RESEARCH', 'ANALYSIS']) : level === 'LIMITED' ? ['RESEARCH', 'COMPETITORS', 'ANALYSIS', 'TRENDS'] : [];
  const missing = wanted.filter((id) => !present(id)).map((id) => ({ id, what: catalog[id].what, why: catalog[id].why, action: { label: catalog[id].label, href: catalog[id].href } }));

  const limitations: string[] = [];
  if (!s.performance.present) limitations.push('No paid advertising performance data is available, so channel and budget direction is not based on your own results.');
  if (s.crm.leads === 0) limitations.push('No CRM lead data is available, so lead quality and sales results are not part of this strategy.');
  if (!present('COMPETITORS')) limitations.push('No competitor evidence is available, so positioning is not compared with the market.');
  if (!present('RESEARCH') && !present('TRENDS')) limitations.push('No market research or dated trends are available, so market claims rest on the business context only.');
  if (!s.analysis.id) limitations.push('The Analyse stage has not produced an analysis yet.');
  return { level, eligible: level !== 'INSUFFICIENT', signals, missing, limitations };
}

/**
 * Identifies the inputs that matter to a strategy. Identical fingerprints mean nothing meaningful
 * changed, so no new assessment, generation or AI cost is incurred.
 */
export function fingerprintOf(s: StrategySignals): string {
  const basis = JSON.stringify({
    objective: s.business.objective ? createHash('sha1').update(s.business.objective).digest('hex').slice(0, 12) : null,
    research: s.research.latestId,
    competitors: s.competitors.analysisId,
    trends: [s.trends.count, s.trends.latestAt ? s.trends.latestAt.toISOString().slice(0, 10) : null],
    analysis: s.analysis.id,
    performance: s.performance.present,
    crm: s.crm.leads > 0,
    recs: [...s.recommendations.ids].sort(),
  });
  return createHash('sha1').update(basis).digest('hex').slice(0, 40);
}

/** Newest meaningful input, as epoch ms. A strategy older than this is built on older evidence. */
export function newestInputAt(s: StrategySignals): number | null {
  const stamps = [s.business.updatedAt, s.research.latestAt, s.competitors.analysisAt, s.trends.latestAt, s.analysis.at, s.recommendations.latestAt].filter((d): d is Date => d instanceof Date).map((d) => d.getTime());
  return stamps.length ? Math.max(...stamps) : null;
}
