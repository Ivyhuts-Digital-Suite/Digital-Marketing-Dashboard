import { Types } from 'mongoose';
import { GOOGLE_LIMITS, isDay, type ContentStatus, type GoogleHistory, type GoogleLandingPage } from '@mp/shared';
import { ContentItemModel, type ContentItem } from '../content-studio/models';
import { sourceAuthorizations } from '../objectives/content-eligibility';
import { PerformanceMetricModel } from '../performance/models/performance-metric.model';
import { VideoProjectModel, type VideoProject } from '../video/models';

export const APPROVED_CONTENT: ContentStatus[] = ['APPROVED', 'SCHEDULED', 'PUBLISHED'];
const daysBefore = (today: string, n: number) => new Date(Date.parse(`${today}T00:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);

/**
 * The organization's own synchronized Google Ads performance, per currency, from campaign-level rows only. Sums of stored
 * daily figures; `leads` holds conversions.
 */
export async function googleHistory(org: Types.ObjectId, today: string): Promise<GoogleHistory[]> {
  const from = daysBefore(today, GOOGLE_LIMITS.historyDays);
  const rows = await PerformanceMetricModel.aggregate<{ _id: string; days: string[]; spend: number; impressions: number; clicks: number; conversions: number; from: string; to: string }>([
    { $match: { organizationId: org, provider: 'GOOGLE_ADS', level: 'CAMPAIGN', breakdownType: null, date: { $gte: from, $lte: today } } },
    { $group: { _id: '$currency', days: { $addToSet: '$date' }, spend: { $sum: '$metrics.spendMicros' }, impressions: { $sum: '$metrics.impressions' }, clicks: { $sum: '$metrics.clicks' }, conversions: { $sum: '$metrics.conversions' }, from: { $min: '$date' }, to: { $max: '$date' } } },
  ]);
  return rows.map((r) => ({ currency: r._id, days: r.days.length, spendMinor: Math.round(r.spend / 10_000), impressions: r.impressions, clicks: r.clicks, leads: Math.floor(r.conversions), from: isDay(r.from) ? r.from : from, to: isDay(r.to) ? r.to : today }));
}

export interface PastTerm {
  text: string;
  matchType: string | null;
  currency: string;
  spendMicros: number;
  impressions: number;
  clicks: number;
  conversions: number;
  from: string;
  to: string;
}
/**
 * Past keywords or search terms of the organization's own campaigns. This is what already happened in the account, not
 * search volume or current keyword research.
 */
export async function pastTerms(org: Types.ObjectId, level: 'KEYWORD' | 'SEARCH_TERM', today: string, options: { days?: number; limit?: number; campaignExternalIds?: string[]; adAccountId?: Types.ObjectId; from?: string; to?: string } = {}): Promise<PastTerm[]> {
  const from = options.from ?? daysBefore(today, options.days ?? 90);
  const rows = await PerformanceMetricModel.aggregate<{ _id: { name: string; currency: string }; spend: number; impressions: number; clicks: number; conversions: number; from: string; to: string }>([
    { $match: { organizationId: org, provider: 'GOOGLE_ADS', level, breakdownType: null, date: { $gte: from, $lte: options.to ?? today }, entityName: { $ne: null }, ...(options.campaignExternalIds && { campaignExternalId: { $in: options.campaignExternalIds } }), ...(options.adAccountId && { adAccountId: options.adAccountId }) } },
    { $group: { _id: { name: '$entityName', currency: '$currency' }, spend: { $sum: '$metrics.spendMicros' }, impressions: { $sum: '$metrics.impressions' }, clicks: { $sum: '$metrics.clicks' }, conversions: { $sum: '$metrics.conversions' }, from: { $min: '$date' }, to: { $max: '$date' } } },
    { $sort: { clicks: -1, '_id.name': 1 } },
    { $limit: options.limit ?? 50 },
  ]);
  return rows.map((r) => {
    // Synchronized keywords are named "text [match_type]".
    const m = level === 'KEYWORD' ? /^(.*) \[(exact|phrase|broad|unknown|unspecified)\]$/i.exec(r._id.name) : null;
    return { text: (m ? m[1]! : r._id.name).slice(0, 200), matchType: m ? m[2]!.toUpperCase() : null, currency: r._id.currency, spendMicros: r.spend, impressions: r.impressions, clicks: r.clicks, conversions: r.conversions, from: r.from, to: r.to };
  });
}

/** Approved content and videos a landing page can be planned with (existing records; nothing is copied). */
export async function availableContent(org: Types.ObjectId) {
  const [items, projects] = await Promise.all([
    ContentItemModel.find({ organizationId: org, archivedAt: null, status: { $in: APPROVED_CONTENT } }, { title: 1, status: 1, platform: 1, format: 1, publication: 1, objectiveLink: 1 }).sort({ updatedAt: -1 }).limit(80).lean<ContentItem[]>(),
    VideoProjectModel.find({ organizationId: org, status: 'APPROVED', 'renders.status': 'SUCCEEDED' }, { title: 1, ugc: 1, objectiveLink: 1 }).sort({ updatedAt: -1 }).limit(60).lean<VideoProject[]>(),
  ]);
  const source = await sourceAuthorizations(org, [...items, ...projects]);
  const allowed = (r: { _id: Types.ObjectId }) => source.get(String(r._id))?.eligible !== false;
  return {
    // Approved in a studio, but not selectable: the reason is shown instead of leaving it silently missing.
    blocked: [...source].filter(([, s]) => !s.eligible).map(([id, s]) => ({ id, reason: s.reason!, objective: s.objective })),
    content: items.filter(allowed).map((i) => ({ id: String(i._id), title: i.title, platform: i.platform, format: i.format, publishedUrl: ((i as unknown as { publication?: { url?: string | null } | null }).publication?.url ?? null) as string | null })),
    videos: projects.filter(allowed).map((p) => ({ id: String(p._id), title: p.title, kind: p.ugc ? ('UGC' as const) : ('REMOTION' as const) })),
  };
}

/**
 * The linked content of the landing plan as it is now: whether each record exists in this organization and is approved.
 * Missing records are reported as foreign; the fingerprint changes when content changes or loses its approval.
 */
export async function linkedContent(org: Types.ObjectId, pages: GoogleLandingPage[]) {
  const refs = pages.flatMap((p) => p.content);
  const ids = (kind: string) => [...new Set(refs.filter((r) => r.kind === kind && Types.ObjectId.isValid(r.refId)).map((r) => r.refId))].map((x) => new Types.ObjectId(x));
  const itemIds = ids('CONTENT_ITEM');
  const projectIds = ids('VIDEO_PROJECT');
  const [items, projects] = await Promise.all([
    itemIds.length ? ContentItemModel.find({ organizationId: org, _id: { $in: itemIds } }, { title: 1, status: 1, body: 1, archivedAt: 1, objectiveLink: 1 }).sort({ _id: 1 }).lean<ContentItem[]>() : [],
    projectIds.length ? VideoProjectModel.find({ organizationId: org, _id: { $in: projectIds } }, { title: 1, status: 1, renders: 1, objectiveLink: 1 }).sort({ _id: 1 }).lean<VideoProject[]>() : [],
  ]);
  const missing = refs.filter((r) => !(r.kind === 'CONTENT_ITEM' ? items : projects).some((x) => String(x._id) === r.refId));
  const source = await sourceAuthorizations(org, [...items, ...projects]);
  const allowed = (id: Types.ObjectId) => source.get(String(id))?.eligible !== false;
  // Only records that pass their studio check are reported for their objective, so each record has one reason.
  const studioOk = new Set([...items.filter((i) => APPROVED_CONTENT.includes(i.status) && !i.archivedAt), ...projects.filter((p) => p.status === 'APPROVED' && p.renders.some((r) => r.status === 'SUCCEEDED'))].map((r) => String(r._id)));
  const problems = [
    ...[...source].filter(([id, s]) => !s.eligible && studioOk.has(id)).map(([, s]) => s.reason!),
    ...items.filter((i) => !APPROVED_CONTENT.includes(i.status) || i.archivedAt).map((i) => `“${i.title}” is not approved.`),
    ...projects.filter((p) => p.status !== 'APPROVED' || !p.renders.some((r) => r.status === 'SUCCEEDED')).map((p) => `“${p.title}” is not an approved, rendered video.`),
    ...(missing.length ? [`${missing.length} linked record(s) no longer exist.`] : []),
  ];
  const print = {
    content: items.map((i) => ({ id: String(i._id), usable: APPROVED_CONTENT.includes(i.status) && !i.archivedAt && allowed(i._id), title: i.title, body: JSON.parse(JSON.stringify(i.body ?? null)) as unknown })),
    videos: projects.map((p) => ({ id: String(p._id), usable: p.status === 'APPROVED' && allowed(p._id), renders: p.renders.filter((r) => r.status === 'SUCCEEDED').map((r) => `${r.storageKey ?? ''}@${r.finishedAt ? new Date(r.finishedAt).toISOString() : ''}`) })),
  };
  return { missing, problems, print };
}
