import { vi } from 'vitest';
import { ObjectiveService } from '../../src/modules/objectives/objective.service';

type ObjectiveWrite = 'recordStepOutput' | 'addDeliverable' | 'invalidateApproval';

/** The step a write is aimed at: a positional argument, except for deliverables, which carry it in their input. */
const stepOf = (method: ObjectiveWrite, args: unknown[]) => (method === 'addDeliverable' ? (args[3] as { stepId?: string }).stepId : method === 'invalidateApproval' ? (args[5] ?? 'review') : args[3]);

function intercept(method: ObjectiveWrite, handle: (args: unknown[], run: () => unknown) => unknown) {
  const original = ObjectiveService.prototype[method] as (...args: unknown[]) => unknown;
  return vi.spyOn(ObjectiveService.prototype, method as 'recordStepOutput').mockImplementation(async function (this: ObjectiveService, ...args: unknown[]) {
    return handle(args, () => original.apply(this, args)) as never;
  });
}

/**
 * Pauses one objective write made by a background job, so a test can look at exactly what a client could see at that
 * moment. A job must not report that it has finished while one of its writes to the objective is still to come: a client
 * acting on that report would collide with the write (409) or read the objective without it.
 */
export function holdObjectiveWrite(method: ObjectiveWrite, stepId: string) {
  let release!: () => void;
  let reached!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const entered = new Promise<void>((resolve) => (reached = resolve));
  const spy = intercept(method, async (args, run) => {
    if (stepOf(method, args) === stepId) {
      reached();
      await gate;
    }
    return run();
  });
  return {
    entered,
    release,
    restore: () => {
      release();
      spy.mockRestore();
    },
  };
}

/** Makes the next objective write aimed at a step fail, as a database or concurrency error would. */
export function failObjectiveWrite(method: ObjectiveWrite, stepId: string, when: (args: unknown[]) => boolean = () => true) {
  let failed = false;
  const spy = intercept(method, (args, run) => {
    if (!failed && stepOf(method, args) === stepId && when(args)) {
      failed = true;
      throw new Error(`forced failure of ${method} for ${stepId}`);
    }
    return run();
  });
  return { restore: () => spy.mockRestore(), happened: () => failed };
}

/**
 * Makes the next step save made without a request (that is, by a background job) fail. `saveStep` is an instance field, so
 * the method every step save goes through is intercepted.
 */
export function failJobStepSave() {
  let failed = false;
  const proto = ObjectiveService.prototype as unknown as { stepOp: (...args: unknown[]) => unknown };
  const original = proto.stepOp;
  const spy = vi.spyOn(proto, 'stepOp').mockImplementation(function (this: unknown, ...args: unknown[]) {
    if (!failed && args[0] === null) {
      failed = true;
      throw new Error('forced failure of the job’s step save');
    }
    return original.apply(this, args);
  });
  return { restore: () => spy.mockRestore(), happened: () => failed };
}
