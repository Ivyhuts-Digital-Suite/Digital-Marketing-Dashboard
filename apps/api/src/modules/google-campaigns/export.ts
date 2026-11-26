import { formatKeyword, GOOGLE_BIDDING, GOOGLE_FUNNEL_STAGES, GOOGLE_GOALS, GOOGLE_INTENTS, GOOGLE_KEYWORD_SOURCES, GOOGLE_LIMITS, GOOGLE_MATCH_TYPES, GOOGLE_RESTRICTED_CATEGORIES, totalPlannedMinor, trackedUrl, type GoogleKeyword } from '@mp/shared';
import { Errors } from '../../lib/errors';
import type { GoogleCampaignPlan } from './models';

export type ExportKind = 'configuration' | 'keywords' | 'negatives' | 'ads' | 'budget' | 'landing' | 'research' | 'brief';

/** A CSV cell that cannot be read as a formula by a spreadsheet. */
const csvCell = (v: unknown) => {
  const s = String(v ?? '');
  return `"${(/^[=+\-@\t\r]/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"`;
};
const csv = (rows: unknown[][]) => rows.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
const NOT_AVAILABLE = 'not available';

/**
 * The files a person takes to Google Ads. Every row or header says the content is a local draft and whether it was
 * approved; keyword metrics are written as "not available" rather than left to look like zero.
 */
export function exportFile(kind: ExportKind, plan: GoogleCampaignPlan, objectiveTitle: string, approvals: { campaign: string; budget: string; budgetApprovedBy: string | null }) {
  const c = plan.configuration?.value ?? null;
  const approved = approvals.campaign === 'APPROVED' && approvals.budget === 'APPROVED';
  const status = approved ? 'Approved draft, not created in Google Ads' : 'NOT APPROVED draft';
  const campaignName = c?.campaign.name || objectiveTitle;
  const slug = campaignName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'google-campaign';
  const keywords = plan.keywords?.value ?? [];
  const grouping = plan.grouping?.value ?? { groups: [], negatives: [] };
  const byId = new Map(keywords.map((k) => [k.id, k]));
  const landingOf = (groupKey: string) => plan.landing?.value.find((p) => p.key === c?.adGroups.find((g) => g.groupKey === groupKey)?.landingKey) ?? null;
  const groupName = (key: string) => grouping.groups.find((g) => g.key === key)?.name ?? '';
  const total = plan.budget ? totalPlannedMinor(plan.budget.value) : null;
  const need = (ok: unknown, what: string) => {
    if (!ok) throw Errors.conflict(`Plan ${what} before exporting it.`);
  };
  const file = (suffix: string, contentType: string, content: string) => ({ contentType, filename: `${slug}-${suffix}`, content });

  if (kind === 'research') {
    need(keywords.length, 'keywords');
    return file('keyword-research.csv', 'text/csv', csv([
      ['Keyword', 'Match type', 'Search intent', 'Funnel stage', 'Topic', 'Market', 'Language', 'Destination page', 'Source', 'Evidence', 'Notes', 'Search volume', 'Cost per click', 'Competition'],
      ...keywords.map((k) => [k.text, GOOGLE_MATCH_TYPES[k.matchType], GOOGLE_INTENTS[k.intent], GOOGLE_FUNNEL_STAGES[k.funnel], k.topic, k.market, k.language, k.destinationUrl, GOOGLE_KEYWORD_SOURCES[k.source], k.evidence, k.notes, NOT_AVAILABLE, NOT_AVAILABLE, NOT_AVAILABLE]),
    ]));
  }
  if (kind === 'keywords') {
    need(grouping.groups.length, 'ad groups');
    return file('keywords.csv', 'text/csv', csv([
      ['Campaign', 'Ad group', 'Keyword', 'Match type', 'As written in Google Ads', 'Final URL', 'Status'],
      ...grouping.groups.flatMap((g) => g.keywordIds.map((id) => byId.get(id)).filter((k): k is GoogleKeyword => Boolean(k)).map((k) => [campaignName, g.name, k.text, GOOGLE_MATCH_TYPES[k.matchType], formatKeyword(k.text, k.matchType), k.destinationUrl || landingOf(g.key)?.url || '', status])),
    ]));
  }
  if (kind === 'negatives') {
    need(grouping.negatives.length, 'negative keywords');
    return file('negative-keywords.csv', 'text/csv', csv([
      ['Campaign', 'Level', 'Ad group', 'Negative keyword', 'Match type', 'As written in Google Ads', 'Reason', 'Status'],
      ...grouping.negatives.map((n) => [campaignName, n.level === 'CAMPAIGN' ? 'Campaign' : 'Ad group', n.level === 'AD_GROUP' ? groupName(n.groupKey) : '', n.text, GOOGLE_MATCH_TYPES[n.matchType], formatKeyword(n.text, n.matchType), n.reason, 'Proposed, not applied in Google Ads']),
    ]));
  }
  const heads = Array.from({ length: GOOGLE_LIMITS.headlinesMax }, (_, i) => i);
  const descs = Array.from({ length: GOOGLE_LIMITS.descriptionsMax }, (_, i) => i);
  if (kind === 'ads') {
    need(plan.ads?.value.length, 'ads');
    return file('ads.csv', 'text/csv', csv([
      ['Campaign', 'Ad group', 'Ad', ...heads.flatMap((i) => [`Headline ${i + 1}`, `Headline ${i + 1} position`]), ...descs.flatMap((i) => [`Description ${i + 1}`, `Description ${i + 1} position`]), 'Path 1', 'Path 2', 'Final URL', 'Final URL with tracking', 'Status'],
      ...plan.ads!.value.map((x) => [campaignName, groupName(x.groupKey), x.name, ...heads.flatMap((i) => [x.headlines[i]?.text ?? '', x.headlines[i]?.pin ?? '']), ...descs.flatMap((i) => [x.descriptions[i]?.text ?? '', x.descriptions[i]?.pin ?? '']), x.path1, x.path2, x.finalUrl, c ? trackedUrl(x.finalUrl, c.campaign.tracking) : x.finalUrl, status]),
    ]));
  }
  if (kind === 'budget') {
    need(plan.budget, 'the budget');
    const b = plan.budget!.value;
    return file('budget.csv', 'text/csv', csv([
      ['Item', 'Value'], ['Campaign', campaignName], ['Budget version', plan.budget!.version], ['Budget type', b.budgetType === 'DAILY' ? 'Average daily budget' : 'Campaign total budget'], ['Amount', b.amount], ['Currency', b.currency], ['Start date', b.startDate], ['End date', b.endDate], ['Total planned spend', total === null ? '' : (total / 100).toFixed(2)],
      ...b.allocations.map((a) => [`Planned split: ${a.name}`, `${a.sharePct}% (planning guidance; Google sets the budget per campaign)`]),
      ['Rationale', b.rationale], ...b.risks.map((r) => ['Risk', r]), ...b.assumptions.map((r) => ['Assumption', r]), ['Budget approval', approvals.budget], ['Approved by', approvals.budgetApprovedBy ?? ''], ['Status', status],
    ]));
  }
  if (kind === 'landing') {
    need(plan.landing?.value.length, 'landing pages');
    return file('landing-pages.csv', 'text/csv', csv([
      ['Page', 'URL', 'Objective', 'Conversion action', 'Call to action', 'Requirements', 'Checked on', 'Answered', 'Title seen', 'Status'],
      ...plan.landing!.value.map((p) => {
        const seen = plan.pageChecks.find((x) => x.url === p.url);
        return [p.title || p.key, p.url, p.objective, p.conversionAction, p.cta, p.requirements.join('; '), seen?.checkedAt.slice(0, 10) ?? 'Not checked', seen ? (seen.status ?? seen.error ?? '') : '', seen?.title ?? '', status];
      }),
    ]));
  }
  need(c, 'the campaign');
  const notice = 'LOCAL DRAFT exported from Pulse Grow. It has NOT been created in Google Ads. Create it there by hand.';
  const versions = Object.fromEntries((['strategy', 'keywords', 'grouping', 'audience', 'budget', 'landing', 'ads', 'configuration'] as const).map((p) => [p, plan[p]?.version ?? 0]));
  const groups = grouping.groups.map((g) => {
    const settings = c!.adGroups.find((x) => x.groupKey === g.key);
    return {
      name: g.name, theme: g.theme, maxCpc: settings?.maxCpc ?? null, biddingNote: settings?.biddingNote ?? '', audienceNote: settings?.audienceNote ?? '', landingPage: landingOf(g.key)?.url ?? null,
      keywords: g.keywordIds.map((id) => byId.get(id)).filter((k): k is GoogleKeyword => Boolean(k)).map((k) => ({ keyword: k.text, matchType: k.matchType, status: 'PLANNED' })),
      negativeKeywords: grouping.negatives.filter((n) => n.level === 'AD_GROUP' && n.groupKey === g.key).map((n) => ({ keyword: n.text, matchType: n.matchType })),
      ads: (plan.ads?.value ?? []).filter((x) => x.groupKey === g.key).map((x) => ({ type: 'RESPONSIVE_SEARCH_AD', name: x.name, headlines: x.headlines.filter((h) => h.text.trim()), descriptions: x.descriptions.filter((h) => h.text.trim()), path1: x.path1, path2: x.path2, finalUrl: x.finalUrl, trackedUrl: trackedUrl(x.finalUrl, c!.campaign.tracking) })),
    };
  });
  if (kind === 'configuration') {
    const body = { notice, createdInGoogleAds: false, approvals, versions, exportedAt: new Date().toISOString(), campaign: { ...c!.campaign, status: 'DRAFT' }, budget: plan.budget ? { ...plan.budget.value, totalPlanned: total === null ? null : total / 100 } : null, targeting: plan.audience?.value ?? null, campaignNegativeKeywords: grouping.negatives.filter((n) => n.level === 'CAMPAIGN').map((n) => ({ keyword: n.text, matchType: n.matchType })), adGroups: groups };
    return file('draft.json', 'application/json', JSON.stringify(body, null, 2));
  }
  const b = plan.budget?.value;
  const lines = [
    `# ${campaignName}`, '', `> ${notice}`, '', `Campaign approval: ${approvals.campaign}. Budget approval: ${approvals.budget}${approvals.budgetApprovedBy ? ` by ${approvals.budgetApprovedBy}` : ''}. Campaign version ${versions.configuration}, budget version ${versions.budget}.`, '',
    '## Campaign', '- Type: Search', `- Goal: ${GOOGLE_GOALS[c!.campaign.goal]}`, `- Bidding: ${GOOGLE_BIDDING[c!.campaign.bidding.strategy]}`, `- Restricted category: ${GOOGLE_RESTRICTED_CATEGORIES[c!.campaign.restrictedCategory]}`, `- Search partners: ${c!.campaign.networks.searchPartners ? 'yes' : 'no'}; Display Network: ${c!.campaign.networks.display ? 'yes' : 'no'}`,
    `- Locations: ${plan.audience?.value.locations.filter((l) => !l.excluded).map((l) => l.value).join(', ') || '—'}`, `- Languages: ${plan.audience?.value.languages.join(', ') || '—'}`, `- Conversion: ${c!.campaign.conversion.action || '—'}`,
    ...(b ? [`- Budget: ${b.amount} ${b.currency} ${b.budgetType === 'DAILY' ? 'average daily' : 'campaign total'}, ${b.startDate} to ${b.endDate}, total ${total === null ? '—' : (total / 100).toFixed(2)} ${b.currency}`] : []), '',
    ...groups.flatMap((g) => [`## Ad group: ${g.name}`, `- Landing page: ${g.landingPage ?? '—'}`, `- Keywords: ${g.keywords.map((k) => formatKeyword(k.keyword, k.matchType)).join(', ') || '—'}`, `- Ads: ${g.ads.length}`, '']),
    '## Not known', '- Search volume, cost per click and competition: no keyword data provider is connected.', '',
  ];
  return file('brief.md', 'text/markdown', lines.join('\n'));
}
