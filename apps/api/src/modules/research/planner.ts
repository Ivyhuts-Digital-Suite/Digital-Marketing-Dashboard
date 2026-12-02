import { createHash } from 'node:crypto';
import { RESEARCH_TYPE_DEFS, type ResearchCapability, type ResearchKind } from '@mp/shared';
import type { ResearchSession, StoredFinding, StoredSource } from './models';

export interface PlannedQuery {
  text: string;
  capability: ResearchCapability;
}

type Ctx = ResearchSession['context'];

/** Where the research is about, as a short phrase used to anchor queries. */
export function placeOf(c: Ctx): string {
  return [c.university, c.city, c.country].filter(Boolean).join(', ');
}

/** A readable default title for a session. */
export function defaultTitle(type: ResearchKind, c: Ctx): string {
  const subject = c.topic ?? c.university ?? c.city ?? c.country ?? c.keywords[0] ?? '';
  return `${RESEARCH_TYPE_DEFS[type].label}${subject ? `: ${subject}` : ''}`.slice(0, 160);
}

/** Which of the category's needs are missing from the context (empty = ready to run). */
export function missingContext(type: ResearchKind, c: Ctx): string[] {
  const def = RESEARCH_TYPE_DEFS[type].context;
  const has = (k: string) => {
    const v = (c as unknown as Record<string, unknown>)[k];
    return Array.isArray(v) ? v.length > 0 : Boolean(v);
  };
  const missing: string[] = def.required.filter((k) => !has(k));
  if (def.any && !def.any.some(has)) missing.push(def.any.join(' or '));
  return missing;
}

const web = (text: string): PlannedQuery => ({ text: text.replace(/\s+/g, ' ').trim().slice(0, 300), capability: 'web_search' });

/**
 * Deterministic query plan: the same category and context always produce the same queries, so a
 * session is reproducible and a refresh re-asks exactly what was asked. No model is involved.
 */
/** Research categories where listed inventory and asking prices bear on the question. Audience and intake research do not: inventory is neither. */
export const INSIGHT_RESEARCH: ReadonlySet<ResearchKind> = new Set(['MARKET', 'COUNTRY', 'CITY', 'UNIVERSITY_MARKET', 'INTAKE', 'KEYWORD', 'SEARCH_INTENT', 'CAMPAIGN', 'CONTENT_OPPORTUNITY', 'COMPETITOR_CONTENT', 'COMPETITOR_ADS']);

export function planQueries(type: ResearchKind, c: Ctx, max: number, options: { insightMarket?: boolean } = {}): PlannedQuery[] {
  const topic = c.topic ?? '';
  const place = placeOf(c);
  const kw = c.keywords.join(' ') || topic;
  const wants = new Set(RESEARCH_TYPE_DEFS[type].capabilities);
  const q: PlannedQuery[] = [];
  const add = (p: PlannedQuery) => wants.has(p.capability) && q.push(p);

  const webQueries: Record<ResearchKind, string[]> = {
    MARKET: [`${topic} ${c.country ?? ''} market size demand trends`, `${topic} ${c.country ?? ''} market outlook`],
    COUNTRY: [`${c.country} international student numbers`, `${c.country} student visa accommodation rules`, `${c.country} cost of living for international students`],
    CITY: [`${c.city} student accommodation cost`, `${c.city} student neighbourhoods and life`],
    UNIVERSITY_MARKET: [`${c.university} student housing`, `${c.university} international students numbers`],
    INTAKE: [`${c.university ?? c.country} intake dates application deadlines${c.intake ? ` ${c.intake}` : ''}`],
    COMPETITOR: [`${topic || 'competitors'} competitors positioning pricing ${place}`],
    COMPETITOR_CONTENT: [`${topic || 'competitor'} blog content themes ${place}`],
    COMPETITOR_ADS: [],
    KEYWORD: [`${kw} search queries people use ${place}`],
    SEARCH_INTENT: [`${kw} what searchers want ${place}`],
    AUDIENCE: [`${topic} target audience needs ${place}`],
    CAMPAIGN: [`${topic} campaign examples ${place}`],
    CONTENT_OPPORTUNITY: [`${topic} questions people ask ${place}`, `${topic} content ideas ${place}`],
    TRENDS: [`${topic} latest trends ${place}`],
  };
  for (const t of webQueries[type]) add(web(t));

  // Synchronized Insight figures, only for organizations that have them. Without a place they cover all listings.
  // Not part of a type's required capabilities, so an organization without the integration sees nothing about it.
  if (options.insightMarket && INSIGHT_RESEARCH.has(type) && (place || type !== 'SEARCH_INTENT')) q.push({ text: `Ivyhuts Insight: ${place || 'all listings'}`, capability: 'insight_market' });
  if (c.country || c.city || c.university) {
    add({ text: `Ivyhuts coverage: ${place}`, capability: 'insight_locations' });
    if (c.country || c.city) add({ text: `Ivyhuts listings: ${c.city ?? c.country}`, capability: 'insight_inventory' });
  }
  const subject = topic || place || 'competitors';
  add({ text: `Competitor profiles: ${subject}`, capability: 'competitor_profiles' });
  add({ text: `Competitor ads: ${subject}`, capability: 'competitor_ads' });
  add({ text: `Competitor content: ${subject}`, capability: 'competitor_content' });
  add({ text: `Keyword volume and difficulty: ${kw}`, capability: 'keyword_metrics' });
  return q.slice(0, max);
}

/** A hash of what the research found (kinds, texts and source addresses), to tell whether a refresh changed anything material. */
export function fingerprint(findings: Array<Pick<StoredFinding, 'kind' | 'text'>>, sources: Array<Pick<StoredSource, 'url' | 'title'>>): string {
  // Numbers inside text are part of the finding, so a changed count is a change; ordering is not.
  const lines = [...findings.map((f) => `${f.kind}|${f.text}`), ...sources.map((s) => `src|${s.url ?? s.title}`)].sort();
  return createHash('sha256').update(lines.join('\n')).digest('hex').slice(0, 24);
}
