/**
 * Shared intelligence vocabulary used by every consumer of the organization's marketing
 * intelligence (Content Studio today; other agents as they move onto the shared context service).
 */

/** Intelligence sources the shared context service can collect, in prompt order. */
export const INTELLIGENCE_SOURCE_KINDS = ['BRAIN', 'RESEARCH', 'STRATEGY', 'ANALYTICS', 'RECOMMENDATIONS', 'CAMPAIGNS', 'AUDIENCE', 'CRM', 'OPTIMIZATION'] as const;
export type IntelligenceSourceKind = (typeof INTELLIGENCE_SOURCE_KINDS)[number];
export const INTELLIGENCE_SOURCE_LABELS: Record<IntelligenceSourceKind, string> = {
  BRAIN: 'Marketing Brain',
  RESEARCH: 'Research',
  STRATEGY: 'Strategy',
  ANALYTICS: 'Analytics Intelligence',
  RECOMMENDATIONS: 'Recommendations',
  CAMPAIGNS: 'Campaign performance',
  AUDIENCE: 'Audience Intelligence',
  CRM: 'CRM outcomes',
  OPTIMIZATION: 'Optimization',
};

/**
 * How a piece of context is supported. Only VERIFIED_FACT, CALCULATION and EXTERNAL_RESEARCH
 * (with a retrieved URL) may carry numbers into generated output.
 */
export const EVIDENCE_TYPES = ['VERIFIED_FACT', 'UNVERIFIED_FACT', 'CALCULATION', 'EXTERNAL_RESEARCH', 'APPROVED_PLAN', 'ESTIMATE', 'AI_HYPOTHESIS', 'MEMBER_INPUT'] as const;
export type EvidenceType = (typeof EVIDENCE_TYPES)[number];
export const EVIDENCE_TYPE_LABELS: Record<EvidenceType, string> = {
  VERIFIED_FACT: 'Verified fact',
  UNVERIFIED_FACT: 'Unverified fact',
  CALCULATION: 'Calculation from your data',
  EXTERNAL_RESEARCH: 'Sourced research',
  APPROVED_PLAN: 'Approved plan',
  ESTIMATE: 'Estimate',
  AI_HYPOTHESIS: 'AI hypothesis',
  MEMBER_INPUT: 'Member input',
};
/** Evidence types that may support a number or statistic in generated content. */
export const CITABLE_EVIDENCE_TYPES: readonly EvidenceType[] = ['VERIFIED_FACT', 'CALCULATION', 'EXTERNAL_RESEARCH'];
