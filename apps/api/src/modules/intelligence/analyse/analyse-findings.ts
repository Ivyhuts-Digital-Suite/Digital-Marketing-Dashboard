import type { ConfidenceLevel, RecommendationPriority } from '@mp/shared';
import type { AnalyseCompetitorDto, AnalyseChannelDto, AnalyseFindingDto, AnalyseFunnelDto, AnalyseRecommendationDto, CampaignFindingDto } from '@mp/types';
import type { Recommendation } from '../../ai/models/documents.models';

const PRIORITY_ORDER: Record<AnalyseFindingDto['priority'], number> = { CRITICAL: 0, HIGH: 1, MEDIUM: 2, LOW: 3 };
const TYPE_ORDER: Record<AnalyseFindingDto['type'], number> = { PROBLEM: 0, OPPORTUNITY: 1, POSITIVE: 2 };
const trunc = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);
const SOURCE_LABEL = { CAMPAIGN_DATA: 'Campaign data', CRM: 'CRM' } as const;

interface KindRule {
  type: AnalyseFindingDto['type'];
  area: AnalyseFindingDto['area'];
  confidence: ConfidenceLevel;
}
/** How each rule-based campaign finding is classified. Data-gap findings are shown under Data coverage instead. */
const KIND_RULES: Partial<Record<CampaignFindingDto['kind'], KindRule>> = {
  TOP_PERFORMER: { type: 'POSITIVE', area: 'CAMPAIGN', confidence: 'MEDIUM' },
  UNDERPERFORMER: { type: 'PROBLEM', area: 'CAMPAIGN', confidence: 'MEDIUM' },
  SPEND_WITHOUT_OUTCOMES: { type: 'PROBLEM', area: 'SPEND', confidence: 'MEDIUM' },
  DECLINING: { type: 'PROBLEM', area: 'CONVERSION', confidence: 'MEDIUM' },
  IMPROVING: { type: 'POSITIVE', area: 'CONVERSION', confidence: 'MEDIUM' },
  LEAD_QUALITY: { type: 'PROBLEM', area: 'LEAD_QUALITY', confidence: 'MEDIUM' },
  BUDGET_CONCENTRATION: { type: 'PROBLEM', area: 'SPEND', confidence: 'HIGH' },
};

/** Converts one campaign-intelligence finding into the Analyse shape. Returns null for kinds shown elsewhere. */
export function ruleFindingFromCampaign(f: CampaignFindingDto): AnalyseFindingDto | null {
  const rule = KIND_RULES[f.kind];
  if (!rule) return null;
  const e = f.explanation;
  const priority: AnalyseFindingDto['priority'] = f.kind === 'BUDGET_CONCENTRATION' ? 'LOW' : f.severity === 'critical' ? 'CRITICAL' : f.severity === 'warning' ? 'HIGH' : f.severity === 'positive' ? 'LOW' : 'MEDIUM';
  return {
    id: `rule:${f.id}`,
    type: rule.type,
    area: rule.area,
    title: f.title,
    description: e.what,
    evidence: e.evidence.map((x) => ({ label: x.label, value: x.value, source: SOURCE_LABEL[x.sourceKind as keyof typeof SOURCE_LABEL] ?? 'Campaign data' })),
    businessImpact: e.whyItMatters,
    confidence: rule.confidence,
    priority,
    nextStep: e.nextSteps[0] ?? 'Review the underlying campaign data.',
    layer: 'OBSERVED',
    possibleCauses: e.why ? [e.why] : [],
    affected: f.campaign ? [{ type: 'CAMPAIGN', name: f.campaign.name, href: f.campaign.id ? `/campaigns/${f.campaign.id}` : null }] : [],
    links: e.dashboardHelp,
    limitations: e.limitations,
  };
}

interface FindingInput {
  campaignFindings: CampaignFindingDto[];
  funnel: AnalyseFunnelDto;
  channels: AnalyseChannelDto[];
  competitors: AnalyseCompetitorDto;
}

/** Prioritised problems, opportunities and positives. Every item is computed from stored data or cites collected ads. */
export function buildFindings(i: FindingInput): AnalyseFindingDto[] {
  const out: AnalyseFindingDto[] = i.campaignFindings.map(ruleFindingFromCampaign).filter((x): x is AnalyseFindingDto => x !== null);
  const f = i.funnel;

  // Funnel: many leads, few of which qualify.
  if (f.current && f.scope === 'ORG' && f.current.leads >= 10 && f.leadToQualifiedPct !== null && f.leadToQualifiedPct < 20) {
    const before = f.previous && f.previous.leads >= 10 ? Math.round((f.previous.qualified / f.previous.leads) * 100) : null;
    out.push({
      id: 'rule:funnel-qualification',
      type: 'PROBLEM',
      area: 'LEAD_QUALITY',
      title: `Only ${f.leadToQualifiedPct}% of leads become qualified`,
      description: `${f.current.qualified} of ${f.current.leads} CRM leads were qualified in this period${before !== null ? `, against ${before}% in the period before` : ''}.`,
      evidence: [
        { label: 'CRM leads', value: String(f.current.leads), source: 'CRM' },
        { label: 'Qualified', value: String(f.current.qualified), source: 'CRM' },
        { label: 'Disqualified', value: String(f.current.disqualified), source: 'CRM' },
      ],
      businessImpact: 'Sales time goes into leads that do not progress, and cost per lead looks better than cost per real opportunity.',
      confidence: 'MEDIUM',
      priority: 'HIGH',
      nextStep: 'Check which sources the disqualified leads come from, then tighten targeting or add qualifying questions.',
      layer: 'OBSERVED',
      possibleCauses: ['The audience or offer attracts people outside your customer profile.', 'Leads are not being followed up or statuses are not kept up to date.'],
      affected: [],
      links: [{ label: 'Lead sources', href: '/crm/lead-sources' }, { label: 'Audience Intelligence', href: '/intelligence/audience' }],
      limitations: ['Qualification depends on how consistently your team updates lead statuses.'],
    });
  }

  // Measurement: most leads cannot be tied to a campaign.
  if (f.current && f.scope === 'ORG' && f.current.leads >= 10 && f.unattributedLeads !== null && f.unattributedLeads / f.current.leads >= 0.5) {
    out.push({
      id: 'rule:attribution-gap',
      type: 'PROBLEM',
      area: 'DATA',
      title: `${f.unattributedLeads} of ${f.current.leads} leads cannot be linked to a campaign`,
      description: 'These leads carry no stored evidence (click ID, tagged link or form match) pointing at a campaign, so they are not credited to any campaign and campaign-level CRM results understate reality.',
      evidence: [
        { label: 'Leads without campaign evidence', value: String(f.unattributedLeads), source: 'CRM' },
        { label: 'All CRM leads', value: String(f.current.leads), source: 'CRM' },
      ],
      businessImpact: 'You cannot tell which campaigns produce customers, so budget decisions rest on platform numbers alone.',
      confidence: 'HIGH',
      priority: 'MEDIUM',
      nextStep: 'Add campaign tags (UTM parameters) to ad links and check that lead forms pass them through.',
      layer: 'OBSERVED',
      possibleCauses: ['Ad links are missing UTM parameters.', 'Leads are entered by hand or arrive from offline sources.'],
      affected: [],
      links: [{ label: 'Lead reconciliation', href: '/crm/leads/reconciliation' }],
      limitations: [],
    });
  }

  // Channel efficiency gap, within one currency only.
  for (const currency of new Set(i.channels.map((c) => c.currency))) {
    const rows = i.channels.filter((c) => c.currency === currency && c.platformLeads !== null && c.platformLeads >= 5 && c.cplMicros !== null);
    if (rows.length < 2) continue;
    const sorted = rows.slice().sort((a, b) => a.cplMicros! - b.cplMicros!);
    const cheap = sorted[0]!;
    const dear = sorted[sorted.length - 1]!;
    if (dear.cplMicros! / cheap.cplMicros! < 1.8) continue;
    const ratio = Math.round((dear.cplMicros! / cheap.cplMicros!) * 10) / 10;
    out.push({
      id: `rule:channel-gap:${currency}`,
      type: 'OPPORTUNITY',
      area: 'SPEND',
      title: `${dear.label} leads cost ${ratio}× more than ${cheap.label} leads`,
      description: `Platform-reported cost per lead was higher on ${dear.label} than on ${cheap.label} in ${currency}.`,
      evidence: [
        { label: `${cheap.label} platform leads`, value: String(cheap.platformLeads), source: cheap.label },
        { label: `${dear.label} platform leads`, value: String(dear.platformLeads), source: dear.label },
        { label: 'Cost-per-lead ratio', value: `${ratio}×`, source: 'Calculated' },
      ],
      businessImpact: 'If both channels reach similar people, moving some budget could produce more leads for the same spend.',
      confidence: 'LOW',
      priority: 'MEDIUM',
      nextStep: 'Compare the CRM quality of leads from both channels before moving any budget. Budget changes need approval.',
      layer: 'OBSERVED',
      possibleCauses: ['The two channels count leads differently, so the platforms’ numbers are not strictly comparable.', 'The channels may reach different audiences or serve different goals.'],
      affected: [
        { type: 'CHANNEL', name: dear.label, href: null },
        { type: 'CHANNEL', name: cheap.label, href: null },
      ],
      links: [{ label: 'Marketing analytics', href: '/marketing-analytics' }],
      limitations: ['Platform-reported leads are not CRM leads; quality may differ between channels.'],
    });
  }

  // Competitive opportunities, taken from the competitor analysis with its own ad references.
  const analysis = i.competitors.analysis;
  if (analysis) {
    for (const c of analysis.findings.filter((x) => x.theme === 'OPPORTUNITY').slice(0, 3)) {
      out.push({
        id: `rule:competitive:${c.id}`,
        type: 'OPPORTUNITY',
        area: 'COMPETITIVE',
        title: `Possible market gap: ${trunc(c.text, 90)}`,
        description: `${c.text}${c.reasoning ? ` ${c.reasoning}` : ''}`,
        evidence: c.evidence.map((e) => ({ label: e.competitorName, value: e.excerpt, source: 'Meta Ad Library' })),
        businessImpact: 'A message competitors do not emphasise could help you stand out. That competitors run an ad does not show that it works for them.',
        confidence: c.confidence,
        priority: 'MEDIUM',
        nextStep: 'Test this angle in one campaign or piece of content and compare it with your current results.',
        layer: c.layer === 'OBSERVED' ? 'OBSERVED' : c.layer === 'INTERPRETATION' ? 'INTERPRETATION' : 'HYPOTHESIS',
        possibleCauses: [],
        affected: [{ type: 'COMPETITOR', name: analysis.scopeLabel, href: '/workflow/discover' }],
        links: [{ label: 'Open competitor evidence', href: '/workflow/discover' }],
        limitations: [...(c.limitations ? [c.limitations] : []), 'Competitor spend, reach and results are not available, so their success is unknown.'],
      });
    }
  }

  return out.sort((a, b) => PRIORITY_ORDER[a.priority] - PRIORITY_ORDER[b.priority] || TYPE_ORDER[a.type] - TYPE_ORDER[b.type]).slice(0, 14);
}

/** Outcome hypotheses by finding area. They are always phrased as hypotheses, never as promised results. */
const OUTCOME: Record<AnalyseFindingDto['area'], string> = {
  SPEND: 'Hypothesis: the same budget produces more results if it moves to what already works. Check after two weeks of data.',
  CONVERSION: 'Hypothesis: cost per result returns towards the earlier level if the cause is fixed. Check cost per lead after the change.',
  LEAD_QUALITY: 'Hypothesis: a higher share of leads qualifies. Check the qualified-lead rate over the next few weeks.',
  CAMPAIGN: 'Hypothesis: the campaign’s results become clearer or improve. Compare it with its current numbers after the change.',
  COMPETITIVE: 'Hypothesis: a message competitors do not use earns attention. Compare its click rate and leads with your current ads.',
  DATA: 'Hypothesis: with better tracking, campaign-level results become reliable. Check the share of leads with campaign evidence.',
};
const APPROACH: Record<AnalyseFindingDto['area'], string> = {
  SPEND: 'Review the campaign’s settings and recent changes, decide on a budget or pause change, and apply it through the approval workflow.',
  CONVERSION: 'Look at recent changes to creatives, audience and budget, refresh what looks tired, and track cost per lead for two weeks.',
  LEAD_QUALITY: 'Add qualifying questions to the lead form, review the audience, and keep lead statuses up to date so quality can be measured.',
  CAMPAIGN: 'Open the campaign, review its audience and messaging against better-performing campaigns, then adjust one thing at a time.',
  COMPETITIVE: 'Draft one test message around the gap in Create, run it as a small test, and review the result before scaling.',
  DATA: 'Add campaign tags to ad links, confirm lead forms pass them into the CRM, and re-check attribution after a week.',
};

const REC_PRIORITY: Record<AnalyseFindingDto['priority'], RecommendationPriority> = { CRITICAL: 'CRITICAL', HIGH: 'HIGH', MEDIUM: 'MEDIUM', LOW: 'LOW' };

interface RecInput {
  findings: AnalyseFindingDto[];
  stored: Array<Recommendation>;
  report: string | null;
}

/**
 * Recommended actions. Stored AI recommendations (grounded in the analysis report) are shown when
 * they exist; until then the same findings produce rule-based recommendations, labelled as such.
 */
export function buildRecommendations(i: RecInput): AnalyseRecommendationDto[] {
  if (i.stored.length) {
    return i.stored.map((r) => {
      const titles = [...new Set(r.evidence.map((e) => e.label.split(' — ')[0]!).filter(Boolean))].slice(0, 4);
      const related = Array.isArray(r.related) ? (r.related as Array<{ type: string; name: string; id: string | null }>) : [];
      return {
        key: String(r._id),
        recommendationId: String(r._id),
        origin: 'AI' as const,
        title: r.title,
        what: r.proposedAction || r.title,
        why: r.description,
        supportingFindings: titles,
        affected: related.map((x) => ({ type: x.type === 'CAMPAIGN' ? ('CAMPAIGN' as const) : x.type === 'COMPETITOR' ? ('COMPETITOR' as const) : ('AUDIENCE' as const), name: x.name, href: x.type === 'CAMPAIGN' && x.id ? `/campaigns/${x.id}` : null })),
        expectedOutcome: r.expectedBenefit ? `Hypothesis: ${r.expectedBenefit.replace(/^hypothesis:\s*/i, '')}` : OUTCOME.CAMPAIGN,
        approach: r.approach || 'Review the supporting findings, then agree the change with the person who manages the campaign. Changes to budgets or campaigns need approval.',
        priority: r.priority,
        confidence: r.confidence,
        status: r.status,
        availableToStrategy: r.status === 'ACCEPTED' || r.status === 'IN_PROGRESS' || r.status === 'COMPLETED',
        outcomeIsHypothesis: true as const,
      };
    });
  }
  return i.findings
    .filter((f) => f.type !== 'POSITIVE' && f.priority !== 'LOW')
    .slice(0, 6)
    .map((f) => ({
      key: f.id,
      recommendationId: null,
      origin: 'RULE' as const,
      title: f.nextStep.length > 110 ? trunc(f.nextStep, 110) : f.nextStep,
      what: f.nextStep,
      why: f.businessImpact,
      supportingFindings: [f.id],
      affected: f.affected,
      expectedOutcome: OUTCOME[f.area],
      approach: APPROACH[f.area],
      priority: REC_PRIORITY[f.priority],
      // A rule-based recommendation never claims more than medium confidence.
      confidence: f.confidence === 'HIGH' ? ('MEDIUM' as const) : f.confidence,
      status: null,
      availableToStrategy: false,
      outcomeIsHypothesis: true as const,
    }));
}
