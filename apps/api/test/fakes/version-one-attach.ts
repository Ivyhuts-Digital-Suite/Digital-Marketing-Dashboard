/* eslint-disable @typescript-eslint/no-explicit-any -- response bodies are untyped JSON in these HTTP tests */
import { describe, expect, it } from 'vitest';
import { findWorkflow, type ObjectiveType } from '@mp/shared';
import { initialSteps } from '../../src/modules/objectives/engine';
import { ObjectiveInstanceModel } from '../../src/modules/objectives/models';

interface Reply { status: number; body: any }
interface Harness {
  orgId: () => string;
  type: ObjectiveType;
  workflowKey: string;
  post: (path: string, body?: Record<string, unknown>) => PromiseLike<Reply>;
  patch: (path: string, body: Record<string, unknown>) => PromiseLike<Reply>;
  get: (path: string) => PromiseLike<Reply>;
  /** Generates opportunities and returns one. */
  opportunity: () => Promise<{ id: string; title: string }>;
  /** The route prefix of the objective's own API, e.g. "blogs". */
  base: string;
}

/** Attaching a saved opportunity to an objective created before the current workflow must add to it, never replace. */
export function describeVersionOneAttach(h: Harness) {
  describe('attaching to a version 1 objective', () => {
    const ok = async (p: PromiseLike<Reply>, status = 200) => {
      const r = await p;
      expect(r.status, JSON.stringify(r.body)).toBe(status);
      return r.body.data;
    };

    it('keeps notes, settings, evidence, deliverables and details, and the objective resumes', async () => {
      const created = await ok(h.post('/objectives', { type: h.type, title: 'An older piece of work', description: 'Written long ago' }), 201);
      const id = created.objective.id as string;
      const def = findWorkflow(h.workflowKey, 1)!;
      await ObjectiveInstanceModel.updateOne({ _id: id, organizationId: h.orgId() }, { $set: { workflow: { key: def.key, version: def.version, label: def.label }, steps: initialSteps(def), currentStepId: def.steps[0]!.id } });
      await ok(h.patch(`/objectives/${id}/steps/opportunity`, { output: { notes: 'Written before attaching', decision: 'Berlin first' }, config: { owner: 'content team' } }));
      await ok(h.patch(`/objectives/${id}/steps/research`, { output: { notes: 'Research notes' } }));
      await ok(h.post(`/objectives/${id}/steps/opportunity/evidence`, { model: 'NOTE', label: 'An earlier note', note: 'Kept' }), 201);
      await ok(h.post(`/objectives/${id}/deliverables`, { kind: 'OTHER', title: 'An earlier deliverable', stepId: 'opportunity' }), 201);
      const before = (await ok(h.get(`/objectives/${id}`))).objective;

      const opp = await h.opportunity();
      await ok(h.post(`/${h.base}/opportunities/${opp.id}/attach`, { objectiveId: id }));
      await ok(h.post(`/${h.base}/opportunities/${opp.id}/attach`, { objectiveId: id }));

      const after = (await ok(h.get(`/objectives/${id}`))).objective;
      const step = (o: any, s: string) => o.steps.find((x: any) => x.id === s);
      expect(after.workflow.version).toBe(1);
      expect(after.steps.map((s: any) => s.id)).toEqual(before.steps.map((s: any) => s.id));
      expect(after).toMatchObject({ title: before.title, description: before.description });
      expect(step(after, 'opportunity').output).toMatchObject({ notes: 'Written before attaching', decision: 'Berlin first', opportunityId: opp.id, opportunity: { id: opp.id } });
      expect(step(after, 'opportunity').config).toMatchObject({ owner: 'content team', target: expect.any(Object) });
      expect(step(after, 'research').output).toEqual({ notes: 'Research notes' });
      expect(step(after, 'opportunity').evidence.map((e: any) => e.label)).toContain('An earlier note');
      expect(after.deliverables).toEqual(before.deliverables);
      // Resumption: the old workflow carries on from where it is.
      await ok(h.post(`/objectives/${id}/steps/opportunity/complete`, {}));
      await ok(h.patch(`/objectives/${id}/steps/research`, { output: { notes: 'More research notes' } }));
      expect(step((await ok(h.get(`/objectives/${id}`))).objective, 'opportunity').status).toBe('COMPLETED');
    });
  });
}
