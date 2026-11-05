/**
 * Reporting dates are calendar days (`YYYY-MM-DD`) in the ad account's time zone, exactly as
 * providers report them. Ranges are inclusive on both ends. All arithmetic is done on UTC
 * midnights so daylight-saving changes cannot shift a day.
 */
export const DATE_PRESETS = [
  'today',
  'yesterday',
  'last_7_days',
  'last_14_days',
  'last_30_days',
  'last_90_days',
  'this_month',
  'previous_month',
  'custom',
] as const;
export type DatePreset = (typeof DATE_PRESETS)[number];

export interface DateRange {
  from: string;
  to: string;
}

export const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

const toUtc = (day: string) => {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  return Date.UTC(y, m - 1, d);
};
const fromUtc = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export function addDays(day: string, delta: number): string {
  return fromUtc(toUtc(day) + delta * 86_400_000);
}

/** Inclusive number of days in a range. */
export function daysInRange(range: DateRange): number {
  return Math.round((toUtc(range.to) - toUtc(range.from)) / 86_400_000) + 1;
}

export function isValidDay(day: string): boolean {
  return DAY_PATTERN.test(day) && fromUtc(toUtc(day)) === day;
}

/** Today's calendar date in a time zone. */
export function todayIn(timeZone: string, now: Date = new Date()): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' })
      .formatToParts(now)
      .map((p) => [p.type, p.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day}`;
}

/**
 * Resolves a preset to a range. "Last N days" excludes today (today's data is incomplete),
 * matching the providers' own definitions.
 */
export function resolvePreset(preset: Exclude<DatePreset, 'custom'>, today: string): DateRange {
  switch (preset) {
    case 'today':
      return { from: today, to: today };
    case 'yesterday': {
      const y = addDays(today, -1);
      return { from: y, to: y };
    }
    case 'last_7_days':
      return { from: addDays(today, -7), to: addDays(today, -1) };
    case 'last_14_days':
      return { from: addDays(today, -14), to: addDays(today, -1) };
    case 'last_30_days':
      return { from: addDays(today, -30), to: addDays(today, -1) };
    case 'last_90_days':
      return { from: addDays(today, -90), to: addDays(today, -1) };
    case 'this_month':
      return { from: `${today.slice(0, 7)}-01`, to: today };
    case 'previous_month': {
      const lastOfPrevious = addDays(`${today.slice(0, 7)}-01`, -1);
      return { from: `${lastOfPrevious.slice(0, 7)}-01`, to: lastOfPrevious };
    }
  }
}

/**
 * The comparison period: the same number of days immediately before `range`. Calendar-month
 * presets compare with the whole previous calendar month instead (so "previous month"
 * compares with the month before it, and "this month" with the same days of last month).
 */
export function previousPeriod(range: DateRange, preset?: DatePreset): DateRange {
  if (preset === 'previous_month') {
    const lastOfPrevious = addDays(range.from, -1);
    return { from: `${lastOfPrevious.slice(0, 7)}-01`, to: lastOfPrevious };
  }
  if (preset === 'this_month') {
    const lastOfPrevious = addDays(range.from, -1);
    const from = `${lastOfPrevious.slice(0, 7)}-01`;
    const to = addDays(from, daysInRange(range) - 1);
    return { from, to: to > lastOfPrevious ? lastOfPrevious : to };
  }
  const length = daysInRange(range);
  return { from: addDays(range.from, -length), to: addDays(range.from, -1) };
}

export type Granularity = 'day' | 'week' | 'month';

/** Bucket key: the day itself, the ISO week's Monday, or the first of the month. */
export function bucketOf(day: string, granularity: Granularity): string {
  if (granularity === 'day') return day;
  if (granularity === 'month') return `${day.slice(0, 7)}-01`;
  const weekday = new Date(toUtc(day)).getUTCDay(); // 0 = Sunday
  return addDays(day, -((weekday + 6) % 7));
}

/** Every day in a range, inclusive (used to fill gaps with zero rows in trends). */
export function eachDay(range: DateRange): string[] {
  const days: string[] = [];
  for (let day = range.from; day <= range.to; day = addDays(day, 1)) days.push(day);
  return days;
}

/** Splits a range into consecutive chunks of at most `size` days. */
export function chunkRange(range: DateRange, size: number): DateRange[] {
  const chunks: DateRange[] = [];
  for (let from = range.from; from <= range.to; from = addDays(from, size)) {
    const to = addDays(from, size - 1);
    chunks.push({ from, to: to > range.to ? range.to : to });
  }
  return chunks;
}
