import { formatCount, formatMoney } from './format';

/**
 * What a number means, in a sentence a business owner can use. Values follow the platform's own
 * conventions: money in micros, percentages already multiplied by 100. Returns null when there is
 * no value (an unavailable number is never described as if it were real) or no plain wording exists.
 *
 * These describe the platform-reported figure; they never claim cause, profit or CRM results.
 */
export function describeMetric(key: string, value: number | null | undefined, currency: string | null = null): string | null {
  if (value === null || value === undefined || !Number.isFinite(value)) return null;
  const money = (v: number) => (currency ? formatMoney(v, currency) : null);
  const pct = (v: number) => `${Number(v.toFixed(v < 10 ? 2 : 1))}%`;
  switch (key) {
    case 'spend':
      return money(value) ? `You spent ${money(value)} on ads.` : null;
    case 'impressions':
      return `Your ads were shown ${formatCount(value)} times.`;
    case 'reach':
      return `${formatCount(value)} different people saw your ads.`;
    case 'clicks':
      return `People clicked your ads ${formatCount(value)} times.`;
    case 'ctr':
      return `${pct(value)} of the people who saw your ad clicked it.`;
    case 'cpc':
      return money(value) ? `Each click cost about ${money(value)}.` : null;
    case 'cpm':
      return money(value) ? `Showing your ad 1,000 times cost about ${money(value)}.` : null;
    case 'conversions':
      return `The ad platforms counted ${formatCount(value)} results, such as leads or sales. These are their numbers, not your CRM's.`;
    case 'conversionRate':
      return `${pct(value)} of clicks ended in a result.`;
    case 'costPerConversion':
      return money(value) ? `Each result cost about ${money(value)}.` : null;
    case 'platformLeads':
    case 'leads':
      return `The ad platforms reported ${formatCount(value)} lead actions. Your CRM may hold a different number.`;
    case 'cpl':
      return money(value) ? `Each lead the platforms reported cost about ${money(value)}.` : null;
    case 'frequency':
      return `On average, each person saw your ad ${value.toFixed(1)} times.`;
    case 'roas':
      return `For every 1 you spent, the platform tracked about ${value.toFixed(2)} back in conversion value.`;
    case 'costPerCrmLead':
      return money(value) ? `Each lead linked to these campaigns cost about ${money(value)}.` : null;
    case 'costPerQualified':
      return money(value) ? `Each qualified lead linked to these campaigns cost about ${money(value)}.` : null;
    case 'revenuePerSpend':
      return `For every 1 spent, about ${value.toFixed(2)} came back as won deals linked to these campaigns.`;
    case 'crmLeads':
      return `${formatCount(value)} people enquired, counted once each.`;
    case 'qualified':
      return `${formatCount(value)} leads were judged a genuine opportunity.`;
    case 'won':
      return `${formatCount(value)} deals were closed as won.`;
    default:
      return null;
  }
}

/** Direction of a change in everyday words. Returns null when there is nothing to compare. */
export function describeChange(changePct: number | null, better: 'UP' | 'DOWN' | 'NEUTRAL'): string | null {
  if (changePct === null) return null;
  if (changePct === 0) return 'The same as the previous period.';
  const up = changePct > 0;
  const size = Math.abs(changePct);
  const word = up ? 'up' : 'down';
  const verdict = better === 'NEUTRAL' ? '' : (better === 'UP') === up ? ', which is good news' : ', which is worth a look';
  return `${size}% ${word} on the previous period${verdict}.`;
}
