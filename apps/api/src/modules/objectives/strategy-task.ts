import type { Request } from 'express';
import type { Types } from 'mongoose';
import type { AiTaskKind } from '@mp/shared';
import type { ObjectiveDto } from '@mp/types';
import { AiTaskModel } from '../ai/models/runtime.models';
import type { Actor, ObjectiveService } from './objective.service';

/**
 * The state of a background strategy generation kept on an objective's `strategy` step (`strategyMeta`).
 * The pending marker is written before the job is queued, so it can never overwrite what the job reports.
 */
export interface StrategyMeta {
  status?: string;
  taskId?: string | null;
  error?: string;
  at?: string;
}

/** How long a pending marker may exist without a queued task before the request counts as lost. */
const UNQUEUED_AFTER_MS = 60_000;

export async function startStrategyTask<T extends { _id: Types.ObjectId }>(
  objectives: ObjectiveService, req: Request, actor: Actor, objectiveId: string, stepOutput: Record<string, unknown>, extra: Record<string, unknown>, submit: () => Promise<T>,
): Promise<T> {
  await objectives.saveStep(req, actor, objectiveId, 'strategy', { output: { ...stepOutput, strategyMeta: { status: 'PENDING', taskId: null, at: new Date().toISOString(), ...extra } }, material: false });
  try {
    return await submit();
  } catch (e) {
    // The caller gets the original error. If this write fails too, the marker without a task is reported as failed later.
    await objectives.recordStepOutput(null, actor, objectiveId, 'strategy', { strategyMeta: { status: 'FAILED', error: 'The request could not be started.' } }).catch(() => undefined);
    throw e;
  }
}

/** Reports the strategy task; if it failed after being queued, records that on the step so the page stops waiting. */
export async function strategyTaskStatus(objectives: ObjectiveService, actor: Actor, o: ObjectiveDto, kind: AiTaskKind) {
  const meta = ((o.steps.find((s) => s.id === 'strategy')?.output as { strategyMeta?: StrategyMeta } | undefined)?.strategyMeta ?? null) as StrategyMeta | null;
  if (meta?.status !== 'PENDING') return { meta };
  // The marker is written before the task exists, so the task is found by what it was asked to do.
  const filter = meta.taskId ? { _id: meta.taskId } : { kind, 'input.objectiveId': o.id, ...(meta.at && { createdAt: { $gte: new Date(meta.at) } }) };
  const task = await AiTaskModel.findOne({ ...filter, organizationId: actor.tenant.organizationId }, { status: 1, error: 1 }).sort({ createdAt: -1 }).lean<{ _id: Types.ObjectId; status: string; error?: { message?: string } | null }>();
  const found: StrategyMeta = { ...meta, taskId: meta.taskId ?? (task ? String(task._id) : null) };
  let failure: string | null = null;
  if (task && (task.status === 'FAILED' || task.status === 'CANCELLED')) failure = task.status === 'CANCELLED' ? 'The strategy was cancelled.' : (task.error?.message ?? 'The strategy could not be generated.');
  else if (!task && meta.at && Date.now() - new Date(meta.at).getTime() > UNQUEUED_AFTER_MS) failure = 'The request could not be started.';
  if (!failure) return { meta: found };
  const next: StrategyMeta = { ...found, status: 'FAILED', error: failure };
  if (o.allowed.edit) await objectives.recordStepOutput(null, actor, o.id, 'strategy', { strategyMeta: next }).catch(() => undefined);
  return { meta: next };
}
