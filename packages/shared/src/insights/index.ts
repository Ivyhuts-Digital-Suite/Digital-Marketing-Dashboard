/**
 * Advanced analytics and audience intelligence (M8): statistics helpers and segment vocabulary.
 * Everything here is pure and works on aggregates; no function sees individual records.
 */

export interface AnomalyPoint {
  index: number;
  value: number;
  expected: number;
  /** Robust z-score (modified z using the median absolute deviation). */
  score: number;
  direction: 'up' | 'down';
}

const median = (values: number[]) => {
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
};

/**
 * Flags points that deviate strongly from the trailing window, using the median and the median
 * absolute deviation (robust to earlier outliers). Missing values (null) are skipped — they are
 * never treated as zero — and do not count toward the window.
 */
export function detectAnomalies(series: Array<number | null>, options: { window?: number; minPoints?: number; threshold?: number } = {}): AnomalyPoint[] {
  const window = options.window ?? 14;
  const minPoints = options.minPoints ?? 7;
  const threshold = options.threshold ?? 3.5;
  const out: AnomalyPoint[] = [];
  const history: number[] = [];
  series.forEach((value, index) => {
    if (value === null || !Number.isFinite(value)) return;
    if (history.length >= minPoints) {
      const recent = history.slice(-window);
      const med = median(recent);
      const mad = median(recent.map((v) => Math.abs(v - med)));
      // MAD of 0 (flat history): fall back to the mean absolute deviation, then to a relative scale.
      const meanAbs = recent.reduce((n, v) => n + Math.abs(v - med), 0) / recent.length;
      const scale = mad > 0 ? mad / 0.6745 : meanAbs > 0 ? meanAbs * 1.2533 : Math.abs(med) * 0.1;
      if (scale > 0) {
        const score = (value - med) / scale;
        if (Math.abs(score) >= threshold) out.push({ index, value, expected: med, score: Math.round(score * 100) / 100, direction: score > 0 ? 'up' : 'down' });
      }
    }
    history.push(value);
  });
  return out;
}

/** Standard normal CDF (Abramowitz–Stegun approximation, |error| < 7.5e-8). */
function normalCdf(z: number): number {
  const t = 1 / (1 + 0.2316419 * Math.abs(z));
  const d = 0.3989423 * Math.exp((-z * z) / 2);
  const p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
  return z > 0 ? 1 - p : p;
}

/**
 * Two-proportion z-test of a segment's rate against the rest of the population.
 * Returns null when either group is empty or the pooled rate is 0 or 1 (no variance).
 */
export function twoProportionTest(successA: number, totalA: number, successB: number, totalB: number): { z: number; pValue: number } | null {
  if (totalA <= 0 || totalB <= 0) return null;
  const pooled = (successA + successB) / (totalA + totalB);
  if (pooled <= 0 || pooled >= 1) return null;
  const se = Math.sqrt(pooled * (1 - pooled) * (1 / totalA + 1 / totalB));
  const z = (successA / totalA - successB / totalB) / se;
  return { z: Math.round(z * 100) / 100, pValue: Math.round(2 * (1 - normalCdf(Math.abs(z))) * 10_000) / 10_000 };
}

/** Rate in percent with one decimal, or null when the denominator is zero (unavailable, not 0%). */
export function rate(part: number, whole: number): number | null {
  return whole > 0 ? Math.round((part / whole) * 1000) / 10 : null;
}

// ── Audience segments ────────────────────────────────────────────────────────

/**
 * Segment dimensions over CRM leads. Only these fields can be grouped or filtered on — there is
 * no free-form query. None of them is a sensitive personal characteristic, and none is inferred.
 */
export const SEGMENT_FIELDS = ['source_type', 'channel', 'provider', 'campaign', 'utm_source', 'utm_medium', 'utm_campaign', 'country', 'lead_status', 'consent', 'form'] as const;
export type SegmentField = (typeof SEGMENT_FIELDS)[number];
export const SEGMENT_FIELD_LABELS: Record<SegmentField, string> = {
  source_type: 'Lead source type',
  channel: 'Attributed channel',
  provider: 'Ad platform',
  campaign: 'Attributed campaign',
  utm_source: 'UTM source',
  utm_medium: 'UTM medium',
  utm_campaign: 'UTM campaign',
  country: 'Country (as submitted)',
  lead_status: 'Lead status',
  consent: 'Marketing consent',
  form: 'Form',
};

export const SEGMENT_OPERATORS = ['in', 'not_in'] as const;
export type SegmentOperator = (typeof SEGMENT_OPERATORS)[number];

/** Segments smaller than this are suppressed (no metrics), so individuals cannot be singled out. */
export const MIN_SEGMENT_SIZE = 5;
/** Minimum size for a segment to be flagged as high- or under-performing. */
export const MIN_FLAG_SIZE = 20;
export const MAX_SAVED_SEGMENTS = 50;
export const MAX_SEGMENT_RULES = 5;

export const SEGMENT_FLAGS = ['HIGH_PERFORMING', 'UNDERPERFORMING'] as const;
export type SegmentFlag = (typeof SEGMENT_FLAGS)[number];

/**
 * Flags a segment against the rest of the population on qualification rate: index ≥ 1.2 or ≤ 0.8,
 * statistically significant (p < 0.05) and at least MIN_FLAG_SIZE leads. Otherwise null.
 */
export function segmentFlag(input: { size: number; qualified: number; restSize: number; restQualified: number }): { flag: SegmentFlag | null; index: number | null; test: { z: number; pValue: number } | null } {
  const segRate = input.size > 0 ? input.qualified / input.size : null;
  const restRate = input.restSize > 0 ? input.restQualified / input.restSize : null;
  const index = segRate !== null && restRate ? Math.round((segRate / restRate) * 100) / 100 : null;
  const test = twoProportionTest(input.qualified, input.size, input.restQualified, input.restSize);
  let flag: SegmentFlag | null = null;
  if (index !== null && test && test.pValue < 0.05 && input.size >= MIN_FLAG_SIZE) {
    if (index >= 1.2) flag = 'HIGH_PERFORMING';
    else if (index <= 0.8) flag = 'UNDERPERFORMING';
  }
  return { flag, index, test };
}
