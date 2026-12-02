import type { Types } from 'mongoose';
import type { CompetitorOverviewDto, CompetitorPatternsDto } from '@mp/types';
import { Errors } from '../../lib/errors';
import { computeAdStats } from '../intelligence/ad-stats';
import { CompetitorAdModel, CompetitorAnalysisModel, CompetitorModel, CompetitorSnapshotModel, type AnalysisFinding, type Competitor, type CompetitorAd, type CompetitorAnalysis, type CompetitorSnapshot } from '../intelligence/models';
import { CONFIRMED_DISCOVERY } from '../intelligence/confirmed';

const iso = (d: Date | null | undefined) => (d ? new Date(d).toISOString() : null);
const top = (values: string[], n = 8) => {
  const m = new Map<string, number>();
  for (const v of values) m.set(v, (m.get(v) ?? 0) + 1);
  return [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, n).map(([key, count]) => ({ key, count }));
};

/**
 * Shared, read-only access to the existing Competitor Intelligence data (profiles, collected Meta Ad
 * Library ads, web-scan snapshots and ad analyses). It computes nothing new from the network: scans
 * and ad collection stay in the intelligence module, and this layer only reads what they stored, in
 * a shape any objective can use. Only confirmed, tracked competitors are exposed.
 */
export class CompetitorAccess {
  private readonly tracked = { discoveryStatus: CONFIRMED_DISCOVERY, status: 'TRACKED' } as const;

  async overview(org: Types.ObjectId): Promise<CompetitorOverviewDto> {
    const competitors = await CompetitorModel.find({ organizationId: org, ...this.tracked }).sort({ name: 1 }).limit(100).lean<Competitor[]>();
    const ids = competitors.map((c) => c._id);
    const [adRows, snaps] = await Promise.all([
      CompetitorAdModel.aggregate<{ _id: Types.ObjectId; total: number; active: number; last: Date | null }>([
        { $match: { organizationId: org, competitorId: { $in: ids } } },
        { $group: { _id: '$competitorId', total: { $sum: 1 }, active: { $sum: { $cond: [{ $eq: ['$isActive', true] }, 1, 0] } }, last: { $max: '$lastSeenAt' } } },
      ]),
      CompetitorSnapshotModel.aggregate<{ _id: Types.ObjectId; at: Date }>([{ $match: { organizationId: org, competitorId: { $in: ids } } }, { $group: { _id: '$competitorId', at: { $max: '$capturedAt' } } }]),
    ]);
    const ad = new Map(adRows.map((r) => [String(r._id), r]));
    const snap = new Map(snaps.map((r) => [String(r._id), r.at]));
    return {
      competitors: competitors.map((c) => ({
        id: String(c._id), name: c.name, website: c.website, markets: c.markets, positioning: c.positioning,
        ads: { total: ad.get(String(c._id))?.total ?? 0, active: ad.get(String(c._id))?.active ?? 0, lastCollectedAt: iso(ad.get(String(c._id))?.last ?? null) },
        latestSnapshotAt: iso(snap.get(String(c._id)) ?? null),
      })),
    };
  }

  /** Raw ads for a competitor (bounded). Used by research to cite concrete library links. */
  async ads(org: Types.ObjectId, competitorId: string | Types.ObjectId, limit = 40): Promise<CompetitorAd[]> {
    return CompetitorAdModel.find({ organizationId: org, competitorId }).sort({ lastSeenAt: -1 }).limit(Math.min(limit, 200)).lean<CompetitorAd[]>();
  }

  async patterns(org: Types.ObjectId, competitorId: string): Promise<CompetitorPatternsDto> {
    const c = await CompetitorModel.findOne({ _id: competitorId, organizationId: org, ...this.tracked }).lean<Competitor>();
    if (!c) throw Errors.notFound('Competitor');
    const [ads, snapshot, analysis] = await Promise.all([
      CompetitorAdModel.find({ organizationId: org, competitorId: c._id }).sort({ lastSeenAt: -1 }).limit(500).lean<CompetitorAd[]>(),
      CompetitorSnapshotModel.findOne({ organizationId: org, competitorId: c._id, kind: 'WEB_SCAN' }).sort({ capturedAt: -1 }).lean<CompetitorSnapshot>(),
      CompetitorAnalysisModel.findOne({ organizationId: org, competitorId: c._id }).sort({ generatedAt: -1 }).lean<CompetitorAnalysis>(),
    ]);
    const stats = computeAdStats(ads);
    const limitations: string[] = [];
    if (!ads.length) limitations.push('No ads have been collected for this competitor yet.');
    limitations.push('Calls to action are only counted where the Ad Library returned one; the Ad Library does not expose spend, reach or performance.');
    if (!snapshot) limitations.push('No website scan has been captured for this competitor yet.');
    const findings = ((analysis?.findings ?? []) as AnalysisFinding[]).slice(0, 20);
    return {
      competitor: { id: String(c._id), name: c.name, website: c.website, socialHandles: (c.socialHandles ?? {}) as Record<string, string> },
      ads: {
        total: stats.total, active: stats.active, formats: stats.byFormat, platforms: stats.byPlatform,
        callsToAction: top(ads.map((a) => a.callToAction ?? '').filter(Boolean)),
        repeatedHeadlines: stats.repeatedHeadlines, destinations: stats.captionDomains,
        countries: top(ads.flatMap((a) => a.countries ?? [])),
      },
      themes: (snapshot?.observations ?? []).slice(0, 30).map((o) => ({ aspect: o.aspect, text: o.text, capturedAt: iso(snapshot!.capturedAt)! })),
      analysis: analysis ? { generatedAt: iso(analysis.generatedAt)!, summary: analysis.summary, findings: findings.map((f) => ({ layer: f.layer, theme: f.theme, text: f.text, confidence: f.confidence })) } : null,
      limitations,
    };
  }
}
