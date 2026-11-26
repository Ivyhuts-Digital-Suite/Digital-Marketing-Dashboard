import type { Request } from 'express';
import { OBJECTIVE_LIMITS } from '@mp/shared';
import type { ObjectiveDto } from '@mp/types';
import { Errors } from '../../lib/errors';
import type { Actor, ObjectiveService } from './objective.service';

/**
 * Records a chosen opportunity on an objective's `opportunity` step by adding to what the step holds, never replacing it.
 * A version 1 step is edited by hand in the generic workspace, which does not show the stored choice, so it is also added
 * there as a note.
 */
export async function attachOpportunityToStep(
  objectives: ObjectiveService, req: Request, actor: Actor, o: ObjectiveDto,
  choice: { target: unknown; output: Record<string, unknown>; label: string; note: string },
): Promise<ObjectiveDto> {
  const step = o.steps.find((s) => s.id === 'opportunity');
  if (!step) throw Errors.conflict('This objective has no opportunity step.');
  const dto = await objectives.saveStep(req, actor, o.id, 'opportunity', { config: { ...step.config, target: choice.target }, output: { ...step.output, ...choice.output } });
  const label = choice.label.slice(0, 200);
  if (o.workflow.version >= 2 || step.evidence.some((e) => e.label === label)) return dto;
  return objectives.addEvidence(req, actor, o.id, 'opportunity', { model: 'NOTE', label, note: choice.note.slice(0, OBJECTIVE_LIMITS.note) } as never);
}
