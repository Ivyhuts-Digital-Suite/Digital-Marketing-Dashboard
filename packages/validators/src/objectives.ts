import { z } from 'zod';
import { DELIVERABLE_KINDS, OBJECTIVE_ACTIONS, OBJECTIVE_LIMITS, OBJECTIVE_REF_MODELS, OBJECTIVE_STATUSES, OBJECTIVE_TYPES, REVIEW_SUBJECT_KINDS } from '@mp/shared';
import { objectIdSchema } from './common';

const text = (max: number) => z.string().trim().max(max, `Must be at most ${max} characters`);
const blankToUndefined = (v: unknown) => (v === null || (typeof v === 'string' && v.trim() === '') ? undefined : v);
const optionalText = (max: number) => z.preprocess(blankToUndefined, text(max).optional());
const stepId = z.string().regex(/^[a-z0-9-]{1,40}$/, 'Invalid step');
const shortId = z.string().regex(/^[a-z0-9]{6,32}$/i, 'Invalid identifier');

/** A JSON object whose serialized size is bounded. Keys beginning with "$" are never accepted. */
const boundedObject = (maxBytes: number) =>
  z
    .record(z.string().max(80), z.unknown())
    .superRefine((value, ctx) => {
      const json = JSON.stringify(value);
      if (json.length > maxBytes) ctx.addIssue({ code: 'custom', message: `Too large (limit ${Math.round(maxBytes / 1024)} KB)` });
      if (/"\$[^"]*"\s*:/.test(json)) ctx.addIssue({ code: 'custom', message: 'Keys must not start with $' });
    });

export const objectiveCreateSchema = z
  .object({
    type: z.enum(OBJECTIVE_TYPES),
    title: text(OBJECTIVE_LIMITS.title).min(1, 'Give it a title'),
    description: optionalText(OBJECTIVE_LIMITS.description),
  })
  .strict();

export const objectiveUpdateSchema = z
  .object({
    title: text(OBJECTIVE_LIMITS.title).min(1, 'Give it a title').optional(),
    description: z.union([text(OBJECTIVE_LIMITS.description), z.null()]).optional(),
    version: z.number().int().min(0),
  })
  .strict()
  .refine((b) => b.title !== undefined || b.description !== undefined, 'Nothing to change');

export const objectiveListQuerySchema = z
  .object({
    type: z.enum(OBJECTIVE_TYPES).optional(),
    status: z.enum(OBJECTIVE_STATUSES).optional(),
    /** `active` = not completed/cancelled/archived, `done` = completed, `archived` = archived or cancelled. */
    lane: z.enum(['active', 'done', 'archived', 'all']).default('all'),
    q: z.preprocess(blankToUndefined, text(100).optional()),
    page: z.coerce.number().int().min(1).max(1000).default(1),
    limit: z.coerce.number().int().min(1).max(50).default(20),
  })
  .strict();

export const objectiveActionSchema = z.object({ action: z.enum(OBJECTIVE_ACTIONS), note: optionalText(OBJECTIVE_LIMITS.note) }).strict();

export const objectiveCurrentStepSchema = z.object({ stepId }).strict();

export const stepSaveSchema = z
  .object({
    config: boundedObject(OBJECTIVE_LIMITS.stepConfigBytes).optional(),
    output: boundedObject(OBJECTIVE_LIMITS.stepOutputBytes).optional(),
    /** Set to false to say a change to a finished step does not affect later steps. */
    material: z.boolean().optional(),
    /** The revision the editor started from; a different current revision is a conflict. */
    expectedRevision: z.number().int().min(0).optional(),
  })
  .strict()
  .refine((b) => b.config !== undefined || b.output !== undefined, 'Nothing to save');

export const stepCompleteSchema = z.object({ output: boundedObject(OBJECTIVE_LIMITS.stepOutputBytes).optional() }).strict();
export const stepReasonSchema = z.object({ reason: optionalText(OBJECTIVE_LIMITS.note) }).strict();
export const stepErrorSchema = z.object({ message: text(500).min(1) }).strict();

export const evidenceAddSchema = z
  .object({
    model: z.enum(OBJECTIVE_REF_MODELS),
    refId: objectIdSchema.optional(),
    label: text(200).min(1, 'Describe the evidence'),
    url: z.preprocess(blankToUndefined, z.url({ protocol: /^https?$/, message: 'Use an http(s) link' }).max(2000).optional()),
    note: optionalText(OBJECTIVE_LIMITS.note),
  })
  .strict()
  .superRefine((b, ctx) => {
    if (b.model === 'URL' && !b.url) ctx.addIssue({ code: 'custom', path: ['url'], message: 'Add the link' });
    if (b.model === 'NOTE' && !b.note) ctx.addIssue({ code: 'custom', path: ['note'], message: 'Write the note' });
    if (b.model !== 'URL' && b.model !== 'NOTE' && !b.refId) ctx.addIssue({ code: 'custom', path: ['refId'], message: 'Choose the record' });
  });

export const deliverableAddSchema = z
  .object({
    kind: z.enum(DELIVERABLE_KINDS),
    title: text(200).min(1, 'Name the deliverable'),
    stepId: stepId.optional(),
    model: z.enum(OBJECTIVE_REF_MODELS).optional(),
    refId: objectIdSchema.optional(),
    url: z.preprocess(blankToUndefined, z.url({ protocol: /^https?$/, message: 'Use an http(s) link' }).max(2000).optional()),
  })
  .strict()
  .superRefine((b, ctx) => {
    if (b.model && b.model !== 'URL' && b.model !== 'NOTE' && !b.refId) ctx.addIssue({ code: 'custom', path: ['refId'], message: 'Choose the record' });
  });

export const reviewRequestSchema = z
  .object({
    kind: z.enum(REVIEW_SUBJECT_KINDS).default('OBJECTIVE'),
    stepId: stepId.optional(),
    deliverableId: shortId.optional(),
    note: optionalText(OBJECTIVE_LIMITS.comment),
  })
  .strict()
  .superRefine((b, ctx) => {
    if (b.kind === 'STEP' && !b.stepId) ctx.addIssue({ code: 'custom', path: ['stepId'], message: 'Choose the step' });
    if (b.kind === 'DELIVERABLE' && !b.deliverableId) ctx.addIssue({ code: 'custom', path: ['deliverableId'], message: 'Choose the deliverable' });
  });

export const reviewDecisionSchema = z
  .object({ decision: z.enum(['APPROVE', 'REJECT']), comment: optionalText(OBJECTIVE_LIMITS.comment) })
  .strict()
  .superRefine((b, ctx) => {
    if (b.decision === 'REJECT' && !b.comment) ctx.addIssue({ code: 'custom', path: ['comment'], message: 'Say what needs to change' });
  });

export const objectiveActivityQuerySchema = z
  .object({ limit: z.coerce.number().int().min(1).max(100).default(30), before: z.preprocess(blankToUndefined, z.iso.datetime().optional()) })
  .strict();

export type ObjectiveCreateInput = z.infer<typeof objectiveCreateSchema>;
export type ObjectiveUpdateInput = z.infer<typeof objectiveUpdateSchema>;
export type ObjectiveListQuery = z.infer<typeof objectiveListQuerySchema>;
export type StepSaveInput = z.infer<typeof stepSaveSchema>;
export type EvidenceAddInput = z.infer<typeof evidenceAddSchema>;
export type DeliverableAddInput = z.infer<typeof deliverableAddSchema>;
export type ReviewRequestInput = z.infer<typeof reviewRequestSchema>;
export type ReviewDecisionInput = z.infer<typeof reviewDecisionSchema>;
