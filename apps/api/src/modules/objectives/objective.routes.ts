import { Router, type Request } from 'express';
import { Types } from 'mongoose';
import { z } from 'zod';
import {
  deliverableAddSchema,
  evidenceAddSchema,
  objectiveActionSchema,
  objectiveActivityQuerySchema,
  objectiveCreateSchema,
  objectiveCurrentStepSchema,
  objectiveListQuerySchema,
  objectiveUpdateSchema,
  reviewDecisionSchema,
  reviewRequestSchema,
  stepCompleteSchema,
  stepSaveSchema,
} from '@mp/validators';
import type { AppContext } from '../../app-context';
import { input, sendSuccess } from '../../lib/http';
import { authenticate, requireAuth } from '../../middleware/authenticate';
import { requireOrganization, requireTenant } from '../../middleware/organization-context';
import { ObjectiveService, type Actor } from './objective.service';
import { createObjectiveSopRouter } from './sop';

const oid = z.string().regex(/^[a-f\d]{24}$/i, 'Invalid ID');
const idParam = z.object({ id: oid }).strict();
const stepParam = z.object({ id: oid, stepId: z.string().regex(/^[a-z0-9-]{1,40}$/, 'Invalid step') }).strict();
const stepEvidenceParam = z.object({ id: oid, stepId: z.string().regex(/^[a-z0-9-]{1,40}$/), evidenceId: z.string().regex(/^[a-z0-9]{6,32}$/i) }).strict();
const evidenceParam = z.object({ id: oid, evidenceId: z.string().regex(/^[a-z0-9]{6,32}$/i) }).strict();
const deliverableParam = z.object({ id: oid, deliverableId: z.string().regex(/^[a-z0-9]{6,32}$/i) }).strict();
const reviewParam = z.object({ id: oid, reviewId: oid }).strict();

/**
 * /api/v1/objectives: objective instances and their workflows. Authentication and organization
 * context come first; per-type permissions are enforced in the service because they depend on the
 * objective's type (content objectives use content permissions, ad objectives campaign ones).
 */
export function createObjectiveRouter(ctx: AppContext) {
  const service = new ObjectiveService(ctx);
  const router = Router();
  router.use(authenticate(ctx), requireOrganization(ctx));
  const actorOf = (req: Request): Actor => ({ tenant: requireTenant(req), userId: new Types.ObjectId(String(requireAuth(req).userId)) });
  const id = (req: Request) => input.params(req, idParam).id;
  const step = (req: Request) => input.params(req, stepParam);

  router.use(createObjectiveSopRouter(ctx, service, actorOf));
  router.get('/definitions', (req, res) => sendSuccess(res, { items: service.definitions(actorOf(req)) }));
  router.get('/summary', async (req, res) => sendSuccess(res, await service.summary(actorOf(req))));
  router.get('/', async (req, res) => {
    const { items, meta } = await service.list(actorOf(req), input.query(req, objectiveListQuerySchema));
    sendSuccess(res, { items }, { meta });
  });
  router.post('/', async (req, res) => sendSuccess(res, { objective: await service.create(req, actorOf(req), input.body(req, objectiveCreateSchema)) }, { status: 201 }));
  router.get('/:id', async (req, res) => sendSuccess(res, { objective: await service.view(actorOf(req), id(req)) }));
  router.patch('/:id', async (req, res) => sendSuccess(res, { objective: await service.update(req, actorOf(req), id(req), input.body(req, objectiveUpdateSchema)) }));
  router.post('/:id/actions', async (req, res) => {
    const b = input.body(req, objectiveActionSchema);
    sendSuccess(res, { objective: await service.act(req, actorOf(req), id(req), b.action, b.note) });
  });
  router.get('/:id/activity', async (req, res) => {
    const q = input.query(req, objectiveActivityQuerySchema);
    sendSuccess(res, await service.activity(actorOf(req), id(req), q.limit, q.before));
  });
  router.put('/:id/current-step', async (req, res) => sendSuccess(res, { objective: await service.setCurrentStep(req, actorOf(req), id(req), input.body(req, objectiveCurrentStepSchema).stepId) }));

  // Steps
  router.post('/:id/steps/:stepId/start', async (req, res) => {
    const p = step(req);
    sendSuccess(res, { objective: await service.startStep(req, actorOf(req), p.id, p.stepId) });
  });
  router.patch('/:id/steps/:stepId', async (req, res) => {
    const p = step(req);
    sendSuccess(res, { objective: await service.saveStep(req, actorOf(req), p.id, p.stepId, input.body(req, stepSaveSchema)) });
  });
  router.post('/:id/steps/:stepId/complete', async (req, res) => {
    const p = step(req);
    sendSuccess(res, { objective: await service.completeStep(req, actorOf(req), p.id, p.stepId, input.body(req, stepCompleteSchema).output) });
  });
  router.post('/:id/steps/:stepId/skip', async (req, res) => {
    const p = step(req);
    sendSuccess(res, { objective: await service.skipStep(req, actorOf(req), p.id, p.stepId) });
  });
  router.post('/:id/steps/:stepId/reopen', async (req, res) => {
    const p = step(req);
    sendSuccess(res, { objective: await service.reopenStep(req, actorOf(req), p.id, p.stepId) });
  });
  router.post('/:id/steps/:stepId/confirm', async (req, res) => {
    const p = step(req);
    sendSuccess(res, { objective: await service.confirmStep(req, actorOf(req), p.id, p.stepId) });
  });

  // Evidence (on a step, or on the objective itself)
  router.post('/:id/steps/:stepId/evidence', async (req, res) => {
    const p = step(req);
    sendSuccess(res, { objective: await service.addEvidence(req, actorOf(req), p.id, p.stepId, input.body(req, evidenceAddSchema)) }, { status: 201 });
  });
  router.delete('/:id/steps/:stepId/evidence/:evidenceId', async (req, res) => {
    const p = input.params(req, stepEvidenceParam);
    sendSuccess(res, { objective: await service.removeEvidence(req, actorOf(req), p.id, p.stepId, p.evidenceId) });
  });
  router.post('/:id/evidence', async (req, res) => sendSuccess(res, { objective: await service.addEvidence(req, actorOf(req), id(req), null, input.body(req, evidenceAddSchema)) }, { status: 201 }));
  router.delete('/:id/evidence/:evidenceId', async (req, res) => {
    const p = input.params(req, evidenceParam);
    sendSuccess(res, { objective: await service.removeEvidence(req, actorOf(req), p.id, null, p.evidenceId) });
  });

  // Deliverables
  router.post('/:id/deliverables', async (req, res) => sendSuccess(res, { objective: await service.addDeliverable(req, actorOf(req), id(req), input.body(req, deliverableAddSchema)) }, { status: 201 }));
  router.delete('/:id/deliverables/:deliverableId', async (req, res) => {
    const p = input.params(req, deliverableParam);
    sendSuccess(res, { objective: await service.removeDeliverable(req, actorOf(req), p.id, p.deliverableId) });
  });

  // Reviews: a record of a decision. Approval never publishes, launches or spends.
  router.post('/:id/reviews', async (req, res) => sendSuccess(res, { objective: await service.requestReview(req, actorOf(req), id(req), input.body(req, reviewRequestSchema)) }, { status: 201 }));
  router.post('/:id/reviews/:reviewId/decision', async (req, res) => {
    const p = input.params(req, reviewParam);
    sendSuccess(res, { objective: await service.decide(req, actorOf(req), p.id, p.reviewId, input.body(req, reviewDecisionSchema)) });
  });
  router.post('/:id/reviews/:reviewId/withdraw', async (req, res) => {
    const p = input.params(req, reviewParam);
    sendSuccess(res, { objective: await service.withdraw(req, actorOf(req), p.id, p.reviewId) });
  });

  return { router, service };
}
