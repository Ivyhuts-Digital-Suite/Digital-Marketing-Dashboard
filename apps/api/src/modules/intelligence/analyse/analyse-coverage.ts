import type { AnalyseCompetitorDto, AnalyseFunnelDto, AnalyticsDataState, CoverageItemDto } from '@mp/types';

const DAY = 86_400_000;
const STALE_DAYS = 3;
const INTEGRATIONS = '/workspace/integrations';

export interface CoverageInput {
  kpis: AnalyticsDataState | null;
  canAds: boolean;
  funnel: AnalyseFunnelDto;
  previousHasData: boolean;
  competitors: AnalyseCompetitorDto;
  hasBrain: boolean;
  ai: { ok: boolean; reason: string | null };
  accounts: Array<{ performanceSync: { status: string } }>;
  reportAt: Date | null;
  range: { from: string; to: string };
}

const agoText = (iso: string) => {
  const days = Math.floor((Date.now() - new Date(iso).getTime()) / DAY);
  return days <= 0 ? 'today' : days === 1 ? 'yesterday' : `${days} days ago`;
};

/**
 * What the analysis could and could not use, one line per source. Missing data is explained and
 * paired with the action that fixes it; nothing here blocks the rest of the page.
 */
export function buildCoverage(i: CoverageInput): CoverageItemDto[] {
  const out: CoverageItemDto[] = [];
  const ds = i.kpis;

  // Advertising data
  if (!i.canAds) {
    out.push({ id: 'ads', label: 'Advertising data', state: 'UNAVAILABLE', detail: 'Your role does not include campaign access.', updatedAt: null, action: null });
  } else if (!ds || ds.connectedAccounts === 0) {
    out.push({ id: 'ads', label: 'Advertising data', state: 'NEEDS_CONFIGURATION', detail: 'No Google Ads or Meta Ads account is connected, so spend and campaign results cannot be shown.', updatedAt: null, action: { label: 'Connect an ad account', href: INTEGRATIONS } });
  } else if (ds.selectedAccounts === 0) {
    out.push({ id: 'ads', label: 'Advertising data', state: 'NEEDS_CONFIGURATION', detail: 'Ad accounts are connected but none is selected for reporting.', updatedAt: null, action: { label: 'Choose accounts', href: INTEGRATIONS } });
  } else if (ds.failedAccounts > 0) {
    out.push({ id: 'ads', label: 'Advertising data', state: 'SYNC_FAILED', detail: `${ds.failedAccounts} of ${ds.selectedAccounts} ad account${ds.selectedAccounts === 1 ? '' : 's'} failed the last synchronization${ds.hasDataInRange ? '; the figures shown may be incomplete' : ''}.`, updatedAt: ds.latestSuccessfulSyncAt, action: { label: 'Retry synchronization', kind: 'RETRY_SYNC' } });
  } else if (ds.pendingAccounts > 0 && !ds.hasAnyData) {
    out.push({ id: 'ads', label: 'Advertising data', state: 'UNAVAILABLE', detail: 'The first synchronization is still running. Results appear when it finishes.', updatedAt: null, action: null });
  } else if (!ds.hasDataInRange) {
    out.push({ id: 'ads', label: 'Advertising data', state: 'INSUFFICIENT', detail: `No advertising activity was recorded between ${i.range.from} and ${i.range.to}.`, updatedAt: ds.latestSuccessfulSyncAt, action: { label: 'Synchronize now', kind: 'RETRY_SYNC' } });
  } else if (ds.latestSuccessfulSyncAt && Date.now() - new Date(ds.latestSuccessfulSyncAt).getTime() > STALE_DAYS * DAY) {
    out.push({ id: 'ads', label: 'Advertising data', state: 'INSUFFICIENT', detail: `The newest synchronization was ${agoText(ds.latestSuccessfulSyncAt)}, so recent results may be missing.`, updatedAt: ds.latestSuccessfulSyncAt, action: { label: 'Synchronize now', kind: 'RETRY_SYNC' } });
  } else {
    out.push({ id: 'ads', label: 'Advertising data', state: 'AVAILABLE', detail: `${ds.selectedAccounts} ad account${ds.selectedAccounts === 1 ? '' : 's'} synchronized${ds.latestSuccessfulSyncAt ? `, latest ${agoText(ds.latestSuccessfulSyncAt)}` : ''}.`, updatedAt: ds.latestSuccessfulSyncAt, action: null });
  }

  // Comparison period
  if (i.canAds && ds?.hasDataInRange) {
    out.push(
      i.previousHasData
        ? { id: 'history', label: 'Comparison with the previous period', state: 'AVAILABLE', detail: 'The period before this one has data, so changes can be compared like for like.', updatedAt: null, action: null }
        : { id: 'history', label: 'Comparison with the previous period', state: 'INSUFFICIENT', detail: 'There is no data in the period before this one, so changes cannot be compared yet. Comparisons appear once two equal periods have data.', updatedAt: null, action: null },
    );
  }

  // CRM
  const f = i.funnel;
  if (f.scope === 'NONE' || !f.current) {
    out.push({ id: 'crm', label: 'CRM leads and sales', state: 'UNAVAILABLE', detail: f.reason ?? 'Your role does not include CRM access.', updatedAt: null, action: null });
  } else if (f.current.leads === 0 && (f.previous?.leads ?? 0) === 0) {
    out.push({ id: 'crm', label: 'CRM leads and sales', state: 'NEEDS_CONFIGURATION', detail: 'No CRM leads were received in the last two periods. Connect a lead form or add leads to see lead quality and sales results.', updatedAt: null, action: { label: 'Open the CRM', href: '/crm/leads' } });
  } else if (f.scope === 'OWN') {
    out.push({ id: 'crm', label: 'CRM leads and sales', state: 'INSUFFICIENT', detail: 'You only see leads you own or that were shared with you, so totals and cost per lead are partial.', updatedAt: null, action: null });
  } else if (f.current.leads < 5) {
    out.push({ id: 'crm', label: 'CRM leads and sales', state: 'INSUFFICIENT', detail: `Only ${f.current.leads} lead${f.current.leads === 1 ? '' : 's'} in this period. Rates are hidden below 5 leads because they would be misleading.`, updatedAt: null, action: null });
  } else {
    out.push({ id: 'crm', label: 'CRM leads and sales', state: 'AVAILABLE', detail: `${f.current.leads} leads and ${f.current.won} won deal${f.current.won === 1 ? '' : 's'} in this period.`, updatedAt: null, action: null });
  }

  // Attribution
  if (f.current && f.scope === 'ORG' && f.current.leads > 0) {
    const attributed = f.attributedLeads ?? 0;
    const share = Math.round((attributed / f.current.leads) * 100);
    if (attributed === 0) out.push({ id: 'attribution', label: 'Lead-to-campaign attribution', state: 'INSUFFICIENT', detail: 'No lead carries evidence linking it to a campaign, so CRM results cannot be shown per campaign. Add campaign tags (UTM parameters) to ad links.', updatedAt: null, action: { label: 'Review attribution', href: '/crm/leads/reconciliation' } });
    else if (f.current.leads >= 10 && share < 50) out.push({ id: 'attribution', label: 'Lead-to-campaign attribution', state: 'INSUFFICIENT', detail: `Only ${share}% of leads can be linked to a campaign. Campaign-level CRM results understate reality.`, updatedAt: null, action: { label: 'Review attribution', href: '/crm/leads/reconciliation' } });
    else out.push({ id: 'attribution', label: 'Lead-to-campaign attribution', state: 'AVAILABLE', detail: `${share}% of leads are linked to a campaign by stored evidence.`, updatedAt: null, action: null });
  }

  // Sales outcomes
  if (f.current && f.scope === 'ORG' && f.current.leads >= 5 && f.current.won === 0) {
    out.push({ id: 'sales', label: 'Won deals and revenue', state: 'INSUFFICIENT', detail: 'No deals were closed as won in this period, so revenue and cost per sale are not reported.', updatedAt: null, action: { label: 'Open deals', href: '/crm/deals' } });
  }

  // Website analytics
  out.push({ id: 'website', label: 'Website traffic', state: 'UNAVAILABLE', detail: 'No website analytics integration exists yet. Sessions and on-site behaviour are not part of this analysis.', updatedAt: null, action: null });

  // Competitors
  const c = i.competitors;
  if (!c.available && c.confirmed === 0 && c.reason?.startsWith('You do not')) out.push({ id: 'competitors', label: 'Competitor intelligence', state: 'UNAVAILABLE', detail: c.reason, updatedAt: null, action: null });
  else if (c.confirmed === 0) out.push({ id: 'competitors', label: 'Competitor intelligence', state: 'NEEDS_CONFIGURATION', detail: 'No competitors are confirmed yet. Review the suggestions in Discover to add market context.', updatedAt: null, action: { label: 'Open Discover', href: '/workflow/discover' } });
  else if (c.totalAds === 0) out.push({ id: 'competitors', label: 'Competitor intelligence', state: 'INSUFFICIENT', detail: 'Competitors are confirmed but no ads have been collected. Meta only publishes some ads, mainly in the EU and UK.', updatedAt: null, action: { label: 'Open Discover', href: '/workflow/discover' } });
  else if (!c.analysis) out.push({ id: 'competitors', label: 'Competitor intelligence', state: 'INSUFFICIENT', detail: `${c.totalAds} competitor ads are collected but not yet analysed.`, updatedAt: c.lastCollectedAt, action: { label: 'Open Discover', href: '/workflow/discover' } });
  else out.push({ id: 'competitors', label: 'Competitor intelligence', state: 'AVAILABLE', detail: `${c.totalAds} ads from ${c.confirmed} competitor${c.confirmed === 1 ? '' : 's'}, analysed ${agoText(c.analysis.generatedAt)}. Competitor spend and results are not published.`, updatedAt: c.analysis.generatedAt, action: null });

  // Business context
  out.push(i.hasBrain ? { id: 'business', label: 'Business context', state: 'AVAILABLE', detail: 'Your business profile informs the analysis.', updatedAt: null, action: null } : { id: 'business', label: 'Business context', state: 'NEEDS_CONFIGURATION', detail: 'Add a short description of the business and its goals so recommendations fit your situation.', updatedAt: null, action: { label: 'Open Marketing Brain', href: '/intelligence/brain' } });

  // AI
  out.push(i.ai.ok ? { id: 'ai', label: 'AI analysis', state: 'AVAILABLE', detail: i.reportAt ? `Last written ${agoText(i.reportAt.toISOString())}.` : 'Ready to run.', updatedAt: i.reportAt ? i.reportAt.toISOString() : null, action: null } : { id: 'ai', label: 'AI analysis', state: 'NEEDS_CONFIGURATION', detail: i.ai.reason ?? 'No AI provider is configured. The numbers on this page still work without it.', updatedAt: null, action: { label: 'Open AI settings', href: '/workspace/service-settings' } });
  return out;
}
