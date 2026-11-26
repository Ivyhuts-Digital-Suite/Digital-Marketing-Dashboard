/* eslint-disable @typescript-eslint/no-explicit-any -- response bodies are untyped JSON in these HTTP tests */
import { Types } from 'mongoose';
import { describe, expect, it, vi } from 'vitest';
import type { AiTaskKind } from '@mp/shared';
import type { AppContext } from '../../src/app-context';
import { createAiModule } from '../../src/modules/ai/ai.routes';
import { AiTaskModel } from '../../src/modules/ai/models/runtime.models';
import { AiOrchestrator } from '../../src/modules/ai/runtime/orchestrator';
import { failJobStepSave, failObjectiveWrite, holdObjectiveWrite } from './hold-write';

interface Harness {
  ctx: AppContext;
  orgId: () => string;
  kind: AiTaskKind;
  /** A fresh objective ready for strategy generation. */
  newObjective: () => Promise<{ id: string }>;
  generate: (id: string) => Promise<{ status: number; body: any }>;
  status: (id: string) => Promise<any>;
  objective: (id: string) => Promise<any>;
}

async function until(fn: () => Promise<boolean>) {
  for (let i = 0; i < 300; i += 1) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 40));
  }
  throw new Error('did not settle');
}

/** The completion rules every background strategy generation follows. */
export function describeStrategyCompletion(h: Harness) {
  describe('strategy generation completes only after every write', () => {
    const org = () => new Types.ObjectId(h.orgId());
    const start = async (id: string) => {
      const r = await h.generate(id);
      expect(r.status, JSON.stringify(r.body)).toBe(202);
      return r.body.data.taskId as string;
    };
    const settled = async (id: string) => {
      let meta: any;
      await until(async () => (meta = await h.status(id))?.status !== 'PENDING');
      return meta;
    };
    const taskStatus = async (taskId: string) => (await AiTaskModel.findOne({ organizationId: org(), _id: new Types.ObjectId(taskId) }).lean<{ status: string }>())!.status;
    const deliverables = async (id: string) => (await h.objective(id)).deliverables.filter((d: any) => d.stepId === 'strategy');
    const output = async (id: string) => (await h.objective(id)).steps.find((s: any) => s.id === 'strategy').output;

    it('does not read as done while the deliverable is still being registered', async () => {
      const o = await h.newObjective();
      const write = holdObjectiveWrite('addDeliverable', 'strategy');
      try {
        const taskId = await start(o.id);
        await write.entered;
        expect(await h.status(o.id)).toMatchObject({ status: 'PENDING', taskId });
        expect((await output(o.id)).strategy).toBeUndefined();
        expect(await taskStatus(taskId)).toBe('RUNNING');
        write.release();
        expect(await settled(o.id)).toMatchObject({ status: 'DONE', taskId });
        expect(await deliverables(o.id)).toHaveLength(1);
        await until(async () => (await taskStatus(taskId)) === 'SUCCEEDED');
      } finally {
        write.restore();
      }
    });

    it('reports a failed deliverable registration as failed, and a new attempt registers it once', async () => {
      const o = await h.newObjective();
      const fault = failObjectiveWrite('addDeliverable', 'strategy');
      try {
        const taskId = await start(o.id);
        expect((await settled(o.id)).status).toBe('FAILED');
        expect(fault.happened()).toBe(true);
        expect(await taskStatus(taskId)).toBe('FAILED');
        expect(await deliverables(o.id)).toHaveLength(0);
        expect((await output(o.id)).strategy).toBeUndefined();
      } finally {
        fault.restore();
      }
      await start(o.id);
      expect((await settled(o.id)).status).toBe('DONE');
      expect(await deliverables(o.id)).toHaveLength(1);
    });

    it('reports a failed step write as failed, and a re-queued task completes without duplicates', async () => {
      const o = await h.newObjective();
      // Only the job writes without a request; the pending marker written by the request is left alone.
      const fault = failJobStepSave();
      let taskId: string;
      try {
        taskId = await start(o.id);
        expect((await settled(o.id)).status).toBe('FAILED');
        expect(fault.happened()).toBe(true);
        expect((await output(o.id)).strategy).toBeUndefined();
      } finally {
        fault.restore();
      }
      // What lease recovery does after a worker stops part way: the same task runs again.
      await AiTaskModel.updateOne({ organizationId: org(), _id: new Types.ObjectId(taskId) }, { $set: { status: 'QUEUED', error: null, 'lease.owner': null } });
      await createAiModule(h.ctx).orchestrator.process(h.orgId(), taskId);
      expect(await taskStatus(taskId)).toBe('SUCCEEDED');
      expect(await output(o.id)).toMatchObject({ strategyMeta: { status: 'DONE', taskId }, strategy: expect.any(Object) });
      expect(await deliverables(o.id)).toHaveLength(1);
    });

    it('never lets the pending marker overwrite a job that finished first', async () => {
      const o = await h.newObjective();
      const original = AiOrchestrator.prototype.submit;
      let seenAtSubmit: string | undefined;
      const spy = vi.spyOn(AiOrchestrator.prototype, 'submit').mockImplementation(async function (this: AiOrchestrator, ...args) {
        if (args[2] !== h.kind) return original.apply(this, args);
        seenAtSubmit = (await output(o.id)).strategyMeta?.status;
        const task = await original.apply(this, args);
        // The request is held here until the job is completely finished.
        await until(async () => (await taskStatus(String(task._id))) === 'SUCCEEDED');
        return task;
      });
      try {
        await start(o.id);
      } finally {
        spy.mockRestore();
      }
      expect(seenAtSubmit).toBe('PENDING');
      expect((await h.status(o.id)).status).toBe('DONE');
      expect(await output(o.id)).toMatchObject({ strategyMeta: { status: 'DONE' }, strategy: expect.any(Object) });
    });
  });
}
