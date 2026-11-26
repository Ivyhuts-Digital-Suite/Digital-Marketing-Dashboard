import { modelCapabilities } from './catalog';
import type { AiGenerateRequest, AiGenerateResult, AiProvider } from './types';

export type TestHandler = (req: AiGenerateRequest) => AiGenerateResult | Promise<AiGenerateResult>;

export const TEST_NOTICE = 'Test provider output: generated without a real AI model.';

/** Builds a schema-valid placeholder value: deterministic, clearly labeled, never "insight". */
function placeholder(schema: Record<string, unknown>, key = ''): unknown {
  if (Array.isArray(schema.enum)) return schema.enum[0];
  const type = Array.isArray(schema.type) ? (schema.type as string[]).find((t) => t !== 'null') : schema.type;
  if (schema.anyOf) return placeholder((schema.anyOf as Record<string, unknown>[]).find((s) => s.type !== 'null') ?? {}, key);
  if (type === 'object') {
    const props = (schema.properties ?? {}) as Record<string, Record<string, unknown>>;
    return Object.fromEntries(Object.entries(props).map(([k, v]) => [k, placeholder(v, k)]));
  }
  if (type === 'array') return /ids?$/i.test(key) ? [] : [placeholder((schema.items ?? {}) as Record<string, unknown>, key)];
  if (type === 'integer' || type === 'number') return 0;
  if (type === 'boolean') return false;
  if (type === 'null') return null;
  return TEST_NOTICE;
}

/**
 * Placeholders cannot satisfy length and range rules (providers never see them), so schemas whose
 * output must meet such rules get a fixed, clearly labeled synthetic answer instead.
 */
const SECTIONS = [['HOOK', 6], ['STORY', 12], ['FACTS', 12], ['PRACTICAL EXPLANATION', 14], ['CONCLUSION', 8], ['ADVERTISEMENT', 8]] as const;
const UGC_BRIEF = () => ({
  context: { campaignName: 'Synthetic test campaign', objective: TEST_NOTICE, audience: 'Prospective students', location: 'Berlin, Germany', segment: 'Admitted students', platform: 'Instagram Reels', durationSec: 30 },
  direction: { creatorStyle: TEST_NOTICE, deliveryStyle: 'Natural and conversational', tone: 'Friendly', framing: 'Chest-up', lighting: 'Soft daylight', background: 'A tidy room', orientation: 'PORTRAIT', wardrobe: 'Everyday clothes', audio: 'Speak clearly' },
  script: { hook: 'Moving to Berlin and still no room?', talkingPoints: ['Start the search early', 'Check what is included'], requiredFacts: [{ fact: TEST_NOTICE, sourceIds: ['E1'] }], keyMessage: 'Start your housing search early', cta: 'Explore student accommodation with IVYHUTS.', talkingHeadScript: '', delivery: 'Own words' },
  recording: { orientation: 'PORTRAIT', resolution: '1080p', frameRate: '30 fps', audioQuality: 'Quiet room', length: '20 to 60 seconds', takes: 'Two or three', fileFormat: 'MP4', framingNotes: 'Keep the face centred' },
  restrictions: { unsupportedClaims: ['No invented prices'], brandRestrictions: ['Brand colors only'], sopRestrictions: [], disclaimers: [] },
});
const FIXED: Record<string, () => unknown> = {
  ugc_brief: () => ({ brief: UGC_BRIEF(), notes: [] }),
  ugc_strategy: () => ({
    marketingObjective: `${TEST_NOTICE} Help students plan housing.`, platform: 'Instagram Reels', durationSec: 30, creativeAngle: `${TEST_NOTICE} A student shares their search.`, coreMessage: 'Start your housing search early',
    creatorStyle: 'A current international student, relaxed and honest', hook: 'Moving to Berlin and still no room?', storyProgression: ['Hook', 'Problem', 'What helped', 'Call to action'].map((beat) => ({ beat, description: TEST_NOTICE })),
    talkingPoints: ['Start the search early', 'Check what is included'], ivyhutsSellingPoints: ['Browse student accommodation in one place'], supportingFacts: [{ fact: TEST_NOTICE, evidenceRefs: ['E1'], basis: 'FACT' }],
    visualDirection: 'Creator in a circle on a brand background', cta: 'Explore student accommodation with IVYHUTS.', tone: 'Friendly and honest', evidenceRefs: ['E1', 'K1'], missingInformation: [],
  }),
  video_strategy: () => ({
    marketingObjective: `${TEST_NOTICE} Help students plan housing.`, platform: 'Instagram Reels', durationSec: 60, format: 'Problem, practical checklist, product demonstration', creativeAngle: `${TEST_NOTICE} A calm practical guide.`,
    coreMessage: `${TEST_NOTICE} Start your housing search early.`, hookStrategy: TEST_NOTICE, storyProgression: SECTIONS.map(([section]) => ({ section, beat: TEST_NOTICE })), ivyhutsSellingPoints: ['Browse student accommodation in one place'],
    supportingFacts: [{ fact: TEST_NOTICE, evidenceRefs: ['E1'], basis: 'FACT' }], cta: 'Explore student accommodation with IVYHUTS.', tone: 'Clear and reassuring', visualDirection: 'Student environments, clean typography, brand colors', differentiation: TEST_NOTICE, evidenceRefs: ['E1', 'K1'], missingInformation: [],
  }),
  video_script: () => ({
    sections: SECTIONS.map(([section, durationSec]) => ({ section, voiceover: `${TEST_NOTICE} ${section.toLowerCase()} section of the script, written for review only.`, onScreenText: section === 'ADVERTISEMENT' ? "Housing to Hiring, we've got you covered." : `${section} on-screen text`, durationSec, evidenceRefs: section === 'FACTS' ? ['E1'] : [], note: '' })),
    caption: `${TEST_NOTICE} Caption.`, notes: [],
  }),
  meta_strategy: () => ({
    campaignObjective: 'OUTCOME_LEADS', businessGoal: `${TEST_NOTICE} Collect enquiries before the intake.`, funnelStage: 'CONVERSION', campaignType: 'LEAD_GENERATION', offer: 'Browse student accommodation', coreMessage: 'Start your housing search early.',
    valueProposition: TEST_NOTICE, creativeAngle: `${TEST_NOTICE} A practical checklist.`, cta: 'LEARN_MORE', conversionAction: 'Enquiry form submission', measurementApproach: 'Leads and cost per lead from the synchronized account.', assumptions: ['Students search months ahead (not shown by the research).'], risks: ['Housing ads have restricted targeting.'], missingInformation: [], evidenceRefs: ['E1', 'K1'],
  }),
  google_strategy: () => ({
    campaignGoal: `${TEST_NOTICE} Collect enquiries from people searching for a room.`, goal: 'LEADS', businessObjective: `${TEST_NOTICE} More qualified enquiries before the intake.`, searchIntent: 'TRANSACTIONAL', funnelStage: 'CONVERSION', primaryService: 'Student accommodation listings',
    offer: 'Browse student accommodation', valueProposition: TEST_NOTICE, coreMessage: 'Find a student room before you arrive', conversionAction: 'Enquiry form submission', keywordThemes: ['student accommodation', 'student rooms'], brandStrategy: TEST_NOTICE, competitorConsiderations: TEST_NOTICE,
    assumptions: ['Students search months ahead (not shown by the research).'], risks: ['Student accommodation is normally housing advertising with restricted targeting.'], missingInformation: [], evidenceRefs: ['E1', 'K1'],
  }),
  google_keywords: () => ({
    keywords: [
      { text: 'student rooms for rent', intent: 'TRANSACTIONAL', funnel: 'CONVERSION', matchType: 'PHRASE', topic: 'Rooms', reason: `${TEST_NOTICE} A booking search.` },
      { text: 'student accommodation guide', intent: 'INFORMATIONAL', funnel: 'AWARENESS', matchType: 'PHRASE', topic: 'Guides', reason: `${TEST_NOTICE} A research search.` },
    ],
    notes: [TEST_NOTICE],
  }),
  google_negatives: () => ({ negatives: [{ text: 'jobs', matchType: 'BROAD', reason: `${TEST_NOTICE} Job searches are not relevant.` }, { text: 'free', matchType: 'BROAD', reason: `${TEST_NOTICE} Not a paying search.` }], notes: [TEST_NOTICE] }),
  google_ad: () => ({ headlines: ['Student Rooms Online', 'Compare Student Housing', 'Plan Your Move Early'], descriptions: ['Browse student accommodation in one place before you arrive.', 'See listings and send an enquiry for the rooms you like.'], notes: [TEST_NOTICE] }),
  linkedin_strategy: () => ({
    marketingObjective: `${TEST_NOTICE} Help partners advise students on housing.`, angle: `${TEST_NOTICE} A practical timeline.`, keyMessage: 'Start the housing search early.', audienceAction: 'Share the post with students you advise.', format: 'TEXT_POST',
    tone: 'Clear and professional', positioning: TEST_NOTICE, cta: 'Browse student accommodation with IVYHUTS.', assumptions: ['Partners want a shareable reference (not supported by the research).'], evidenceRefs: ['E1', 'K1'], missingInformation: [],
  }),
  blog_strategy: () => ({
    objective: `${TEST_NOTICE} Help students plan housing.`, searchIntent: 'INFORMATIONAL', primaryKeyword: 'student accommodation', secondaryKeywords: ['student housing'], angle: `${TEST_NOTICE} A practical guide.`,
    differentiation: TEST_NOTICE, competitorPositioning: TEST_NOTICE, ivyhutsRelevance: TEST_NOTICE, ctaStrategy: 'Browse verified rooms', structure: ['Where to look', 'What it costs', 'Before you sign'].map((heading) => ({ heading, purpose: TEST_NOTICE })),
    tone: 'Clear and reassuring', lengthWords: 1200, seoStrategy: TEST_NOTICE, internalLinkIdeas: [], evidenceRefs: ['E1', 'K1'], missingInformation: [],
  }),
};

/**
 * Deterministic provider for automated tests and isolated browser review. It never calls a
 * network service. By default it answers with clearly labeled placeholders that satisfy the
 * requested schema; tests install handlers to script exact replies.
 */
export class TestAiProvider implements AiProvider {
  readonly key = 'test' as const;
  handler: TestHandler | null = null;
  readonly calls: AiGenerateRequest[] = [];

  constructor(private readonly delayMs = 0) {}

  capabilities(model: string) {
    return modelCapabilities('test', model);
  }

  async generate(req: AiGenerateRequest): Promise<AiGenerateResult> {
    this.calls.push(req);
    if (req.signal?.aborted) {
      const e = new Error('aborted');
      e.name = 'AbortError';
      throw e;
    }
    if (this.delayMs) await new Promise((r) => setTimeout(r, this.delayMs));
    if (this.handler) return this.handler(req);
    const fixed = req.responseSchema ? FIXED[req.responseSchema.name] : undefined;
    const text = req.responseSchema ? JSON.stringify(fixed ? fixed() : placeholder(req.responseSchema.schema)) : TEST_NOTICE;
    const inputChars = req.system.length + JSON.stringify(req.messages).length;
    return { text, toolCalls: [], usage: { inputTokens: Math.ceil(inputChars / 4), outputTokens: Math.ceil(text.length / 4) }, stopReason: 'end', raw: null, model: req.model };
  }
}
