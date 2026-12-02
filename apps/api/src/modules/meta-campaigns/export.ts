import { META_CTAS, trackedUrl } from '@mp/shared';
import type { MetaCampaignPlan } from './models';

/** A CSV cell that cannot be read as a formula by a spreadsheet. */
const csvCell = (v: unknown) => {
  const s = String(v ?? '');
  return `"${(/^[=+\-@\t\r]/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"`;
};

export const metaFileStem = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'meta-campaign';

/** The ad copy a person takes to Meta Ads Manager. Every row says whether it was approved; nothing is created in Meta. */
export function metaCopyCsv(plan: MetaCampaignPlan, approved: boolean): string {
  const c = plan.configuration!.value;
  const rows = [['Campaign', 'Ad set', 'Ad', 'Primary text', 'Headline', 'Description', 'Call to action', 'Destination URL with tracking', 'Creative', 'Status'], ...c.ads.map((x) => [c.campaign.name, c.adSets.find((s) => s.key === x.adSetKey)?.name ?? '', x.name, x.primaryText, x.headline, x.description, META_CTAS[x.cta], trackedUrl(x.destinationUrl, x.utm), plan.creatives?.value.find((y) => y.key === x.creativeKey)?.name ?? '', approved ? 'Approved draft, not created in Meta' : 'NOT APPROVED draft'])];
  return rows.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}
