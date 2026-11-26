import type { Types } from 'mongoose';
import { cleanExcerpt } from '../research/providers';
import { ObjectiveInstanceModel, type ObjectiveInstance } from '../objectives/models';
import { IntakeRecordModel, ResearchSessionModel, type IntakeRecord, type ResearchSession } from '../research/models';
import { INTAKE_SOURCE_LABELS, isOfficialIntake } from '@mp/shared';

export interface PackSource {
  id: string;
  sessionId: string;
  sourceId: string;
  title: string;
  url: string | null;
  publisher: string | null;
  excerpt: string | null;
  tier: string;
  type: string;
}
export interface PackFinding {
  id: string;
  sessionId: string;
  findingId: string;
  kind: string;
  text: string;
  sourceIds: string[];
}

export interface EvidencePack {
  objective: ObjectiveInstance;
  opportunity: Record<string, unknown> | null;
  strategy: Record<string, unknown> | null;
  sessions: ResearchSession[];
  sources: PackSource[];
  findings: PackFinding[];
  intake: Array<{ label: string; official: boolean; window: string; sourceUrl: string | null }>;
}

const MAX_SOURCES = 30;
const MAX_FINDINGS = 30;

/**
 * The evidence behind one blog objective: its selected opportunity, its strategy, the research sessions
 * linked to it (numbered E1.. for sources and K1.. for findings, so a model can cite by id only), and
 * the intake records for its country. Provider-written and verified findings only; AI-written findings
 * and inferences are left out, so the model never builds on another model's guesses.
 */
export async function buildEvidencePack(org: Types.ObjectId, objectiveId: string, type: ObjectiveInstance['type'] = 'BLOG'): Promise<EvidencePack | null> {
  const objective = await ObjectiveInstanceModel.findOne({ _id: objectiveId, organizationId: org }).lean<ObjectiveInstance>();
  if (!objective || objective.type !== type) return null;
  const out = (id: string) => (objective.steps.find((s) => s.id === id)?.output ?? {}) as Record<string, unknown>;
  const opportunity = (out('opportunity').opportunity as Record<string, unknown> | undefined) ?? null;
  const strategy = (out('strategy').strategy as Record<string, unknown> | undefined) ?? null;
  const sessions = await ResearchSessionModel.find({ organizationId: org, 'links.objectiveId': objective._id }).sort({ updatedAt: -1 }).limit(8).lean<ResearchSession[]>();
  const sources: PackSource[] = [];
  const findings: PackFinding[] = [];
  const srcKey = new Map<string, string>();
  for (const s of sessions) {
    for (const x of s.sources) {
      if (sources.length >= MAX_SOURCES || x.flagged) continue;
      const key = `${String(s._id)}:${x.id}`;
      const id = `E${sources.length + 1}`;
      srcKey.set(key, id);
      sources.push({ id, sessionId: String(s._id), sourceId: x.id, title: x.title, url: x.url, publisher: x.publisher, excerpt: x.excerpt ? cleanExcerpt(x.excerpt, 400).text : null, tier: x.reliability.tier, type: x.type });
    }
    for (const f of s.findings) {
      if (findings.length >= MAX_FINDINGS || f.aiGenerated || f.kind === 'INFERENCE' || f.kind === 'RECOMMENDATION') continue;
      findings.push({ id: `K${findings.length + 1}`, sessionId: String(s._id), findingId: f.id, kind: f.kind, text: f.text, sourceIds: f.sourceIds.map((sid) => srcKey.get(`${String(s._id)}:${sid}`)).filter((x): x is string => Boolean(x)) });
    }
  }
  const country = (opportunity?.country as string | null | undefined) ?? null;
  const rows = country ? await IntakeRecordModel.find({ organizationId: org, countryKey: country.trim().toLowerCase() }).sort({ monthFrom: 1 }).limit(8).lean<IntakeRecord[]>() : [];
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const intake = rows.map((r) => ({ label: `${r.name} (${INTAKE_SOURCE_LABELS[r.kind]})${r.university ? `, ${r.university}` : ''}`, official: isOfficialIntake(r.kind), window: r.startDate ?? (r.monthFrom === r.monthTo ? MONTHS[r.monthFrom - 1]! : `${MONTHS[r.monthFrom - 1]}–${MONTHS[r.monthTo - 1]}`), sourceUrl: r.sourceUrl }));
  return { objective, opportunity, strategy, sessions, sources, findings, intake };
}

export const evidenceCount = (p: EvidencePack) => p.sources.length + p.findings.length;
