const round1 = (n: number) => Math.round(n * 10) / 10;

/** Relative change in percent, or null when either side is not a usable number or the base is zero. */
export function changePct(current: number, previous: number): number | null {
  if (!Number.isFinite(current) || !Number.isFinite(previous) || previous === 0) return null;
  return round1(((current - previous) / Math.abs(previous)) * 100);
}

/** Part as a percentage of a whole; null when the whole is zero (a share of nothing is not zero). */
export function pctOf(part: number, whole: number): number | null {
  return whole > 0 ? round1((part / whole) * 100) : null;
}
