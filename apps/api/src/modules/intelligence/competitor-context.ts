import type { Types } from 'mongoose';
import { ANALYSIS_LAYER_LABELS, type AnalysisLayer } from '@mp/shared';
import { CompetitorAdModel, CompetitorAnalysisModel, CompetitorModel, type Competitor, type CompetitorAd, type CompetitorAnalysis } from './models';
import { CONFIRMED_DISCOVERY } from './confirmed';

export interface CompetitorContextItem {
  layer: AnalysisLayer | 'PROFILE';
  label: string;
  text: string;
  confidence: 'HIGH' | 'MEDIUM' | 'LOW';
  /** Library link of the first supporting ad (a public source). */
  url: string | null;
  asOf: Date;
  /** Where in the app the member can inspect the evidence. */
  ref: string;
}

/** Shown wherever competitor intelligence reaches a generator: inspiration and differentiation only. */
export const COMPETITOR_USE_RULE = 'Competitor intelligence is for strategic differentiation. Never reproduce competitor ad copy, creatives, logos or offers as our own, and never present their claims as ours.';

/**
 * Competitor intelligence for downstream phases (Analyze, Strategize, Create, Execute planning,
 * Measure/Learn). Reads only stored data: confirmed competitors and the latest market-wide ad
 * analysis. Observed findings keep their ad evidence; interpretations, hypotheses and
 * recommendations stay labelled as AI output. Returns nothing when no ads were analysed, so callers
 * never present empty or invented competitor data.
 */
export async function competitorContextItems(org: Types.ObjectId, opts: { max?: number } = {}): Promise<{ items: CompetitorContextItem[]; analysis: CompetitorAnalysis | null; competitors: number; ads: number; hypotheses: Array<{ id: string; text: string; metricToWatch: string }> }> {
  const max = opts.max ?? 12;
  const [competitors, analysis] = await Promise.all([
    CompetitorModel.find({ organizationId: org, status: 'TRACKED', discoveryStatus: CONFIRMED_DISCOVERY }, { name: 1, classification: 1, positioning: 1, updatedAt: 1 }).limit(25).lean<Competitor[]>(),
    CompetitorAnalysisModel.findOne({ organizationId: org, competitorId: null }).sort({ generatedAt: -1 }).lean<CompetitorAnalysis>(),
  ]);
  const items: CompetitorContextItem[] = [];
  const asOf = analysis?.generatedAt ?? new Date();
  for (const c of competitors.filter((x) => x.positioning).slice(0, 4)) {
    items.push({ layer: 'PROFILE', label: `${c.classification.toLowerCase()} competitor: ${c.name}`, text: `${c.name} (${c.classification.toLowerCase()} competitor) — positioning: ${c.positioning}`, confidence: 'LOW', url: null, asOf: c.updatedAt, ref: '/workflow/discover' });
  }
  if (analysis) {
    const firstAds = [...new Set(analysis.findings.flatMap((f) => f.adIds.slice(0, 1)))];
    const ads = firstAds.length ? await CompetitorAdModel.find({ organizationId: org, _id: { $in: firstAds } }, { libraryUrl: 1 }).lean<Array<Pick<CompetitorAd, '_id' | 'libraryUrl'>>>() : [];
    const urlOf = new Map(ads.map((a) => [String(a._id), a.libraryUrl]));
    const rank = { OBSERVED: 0, INTERPRETATION: 1, HYPOTHESIS: 2, RECOMMENDATION: 3 } as const;
    const conf = { HIGH: 0, MEDIUM: 1, LOW: 2 } as const;
    const chosen = [...analysis.findings].sort((a, b) => rank[a.layer] - rank[b.layer] || conf[a.confidence] - conf[b.confidence]).slice(0, Math.max(0, max - items.length));
    for (const f of chosen) {
      items.push({ layer: f.layer, label: `${ANALYSIS_LAYER_LABELS[f.layer]}: ${f.theme.toLowerCase().replace(/_/g, ' ')}`, text: `${f.text} [${f.adIds.length} supporting ad(s); confidence ${f.confidence.toLowerCase()}${f.limitations ? `; ${f.limitations}` : ''}]`, confidence: f.confidence, url: f.adIds[0] ? (urlOf.get(f.adIds[0]) ?? null) : null, asOf, ref: '/workflow/discover' });
    }
  }
  return { items, analysis, competitors: competitors.length, ads: analysis?.adCount ?? 0, hypotheses: analysis?.hypotheses ?? [] };
}
