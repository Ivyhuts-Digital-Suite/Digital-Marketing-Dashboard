import { Types } from 'mongoose';
import { INTELLIGENCE_LIMITS, type IntelligenceEventType } from '@mp/shared';
import { StrategyModel } from '../ai/models/documents.models';
import { ContentBriefModel } from '../content-studio/models';
import { IntelligenceEventModel } from './models';

/** Events whose data feeds strategies (strategies built before the change may be outdated). */
const STRATEGY_INPUTS: readonly IntelligenceEventType[] = ['performance.synced', 'brain.updated', 'research.updated', 'competitor.updated', 'trend.updated', 'workbook.updated'];
/** Events whose data feeds brief evidence snapshots. */
const BRIEF_INPUTS: readonly IntelligenceEventType[] = ['brain.updated', 'research.updated', 'competitor.updated', 'trend.updated', 'workbook.updated'];

async function flag(model: typeof StrategyModel | typeof ContentBriefModel, filter: Record<string, unknown>, reason: { type: IntelligenceEventType; summary: string; at: Date }) {
  const m = model as unknown as typeof StrategyModel;
  await m.updateMany({ ...filter, outdated: null }, { $set: { outdated: { since: reason.at, reasons: [] } } });
  const r = await m.updateMany(filter, { $push: { 'outdated.reasons': { $each: [reason], $slice: -10 } } });
  return r.modifiedCount;
}

/**
 * Records a change in the organization's intelligence and flags dependent strategies and briefs
 * as potentially outdated. Deterministic and idempotent within a short window (repeated events of
 * the same type and reference are collapsed). Never rewrites approved outputs, never starts AI work.
 */
export async function emitIntelligenceEvent(organizationId: Types.ObjectId | string, type: IntelligenceEventType, summary: string, ref: { type: string; id: string | null } | null = null) {
  const org = new Types.ObjectId(String(organizationId));
  const since = new Date(Date.now() - INTELLIGENCE_LIMITS.eventDedupeMinutes * 60_000);
  const duplicate = await IntelligenceEventModel.exists({ organizationId: org, type, createdAt: { $gte: since }, ...(ref ? { 'ref.type': ref.type, 'ref.id': ref.id } : { ref: null }) });
  if (duplicate) return null;
  const at = new Date();
  const reason = { type, summary: summary.slice(0, 300), at };
  let strategies = 0;
  let briefs = 0;
  if (STRATEGY_INPUTS.includes(type)) strategies = await flag(StrategyModel, { organizationId: org, status: { $in: ['DRAFT', 'PENDING_REVIEW', 'ACCEPTED'] }, createdAt: { $lt: at } }, reason);
  if (BRIEF_INPUTS.includes(type)) briefs = await flag(ContentBriefModel, { organizationId: org, archivedAt: null, evidenceCollectedAt: { $lt: at } }, reason);
  if (type === 'strategy.accepted' && ref?.id) {
    // Briefs built on another revision of the same strategy chain now follow a superseded plan.
    const accepted = await StrategyModel.findOne({ organizationId: org, _id: new Types.ObjectId(ref.id) }, { rootId: 1 }).lean();
    if (accepted) {
      const chain = (await StrategyModel.find({ organizationId: org, rootId: accepted.rootId, _id: { $ne: accepted._id } }, { _id: 1 }).lean()).map((s) => s._id);
      if (chain.length) briefs = await flag(ContentBriefModel, { organizationId: org, archivedAt: null, strategyId: { $in: chain } }, reason);
    }
  }
  const [event] = await IntelligenceEventModel.create([{ organizationId: org, type, summary: summary.slice(0, 500), ref, affected: { strategies, briefs } }]);
  return event!.toObject();
}

/** Fire-and-forget variant for hooks in other modules: an event failure must not fail the caller. */
export function emitIntelligenceEventSafe(organizationId: Types.ObjectId | string, type: IntelligenceEventType, summary: string, ref: { type: string; id: string | null } | null = null, onError?: (error: unknown) => void) {
  void emitIntelligenceEvent(organizationId, type, summary, ref).catch((error: unknown) => onError?.(error));
}
